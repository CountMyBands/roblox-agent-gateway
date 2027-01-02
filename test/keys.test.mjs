// The Keys tab (Alex, 2026-12-05): every secret in one place, never a value.
// Keys and the cookie live on the uploads account; a key's check is Open
// Cloud's introspection answer (a fake fetch here); the gateway's own secrets
// are listed by what and when. The /api/keys routes are the hub's only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createKeys, permissionChips, keyStatus } from '../src/features/keys/index.js';
import { KEYS_INTROSPECT_URL, KEYS_STUDIO_SIGN_IN, KEYS_STUDIO_SIGN_IN_LABEL } from '../src/constants/accounts.js';
import { SCREENING_ENDPOINT_KEY_SECRETS } from '../src/constants/screening.js';
import { makeUploads } from './uploads-fakes.mjs';
import { startGateway } from './helpers.mjs';

const SECRET = 'SECRET-KEY-VALUE-123';

/** A fake Open Cloud introspection: answers by key value. @param {Record<string, {status?: number, body?: *, throws?: boolean}>} byKey */
function introspection(byKey) {
  const calls = [];
  const fetch = async (url, init) => {
    assert.equal(url, KEYS_INTROSPECT_URL);
    const { apiKey } = JSON.parse(init.body);
    calls.push(apiKey);
    const a = byKey[apiKey] ?? { status: 401, body: { errors: [{ message: 'Invalid API Key' }] } };
    if (a.throws) throw new Error('timed out');
    const status = a.status ?? 200;
    return new Response(JSON.stringify(a.body ?? {}), { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetch, calls };
}

const GOOD = {
  name: 'mainaccount', authorizedUserId: 111, enabled: true, expired: false, expirationTimeUtc: null,
  scopes: [
    { name: 'asset', operations: ['read', 'write'] },
    { name: 'universe-places', operations: ['write'], universeIds: ['42'] },
    { name: 'game-pass', operations: ['read', 'write'], universeIds: ['*'] },
  ],
};

async function setup(byKey = { [SECRET]: { body: GOOD } }, o = {}) {
  let now = Date.parse('2026-12-05T12:00:00Z');
  const u = await makeUploads({ now: () => now, ...o });
  const intro = introspection(byKey);
  const keys = createKeys({ uploads: u.feature, secrets: u.secrets, dataDir: path.join(u.dataDir, 'uploads'), activity: u.activity, rules: u.rules, fetch: intro.fetch, now: () => now });
  return { u, keys, intro, tick: (ms) => { now += ms; } };
}

test('adding a key stores it only in the secret store, checks it with Open Cloud, and no view carries the value', async () => {
  const { u, keys, intro } = await setup();
  const view = await keys.add({ label: 'Main key', value: ` ${SECRET} `, uses: ['image', 'badge', 'place'] }, u.hub.caller);
  assert.deepEqual(intro.calls, [SECRET], 'the key went to introspection once');
  assert.equal(view.keys.length, 1);
  const k = view.keys[0];
  assert.equal(k.label, 'Main key');
  assert.equal(k.set, true);
  assert.equal(k.owner.id, '111');
  assert.deepEqual(k.uses, ['image', 'badge', 'place']);
  // Granted: what Open Cloud said (limited = only some games); missing: what its uses need that it lacks.
  assert.deepEqual(k.permissions.granted.map((g) => `${g.name}:${g.operations.join('/')}${g.limited ? '*' : ''}`), ['asset:read/write', 'game-pass:read/write', 'universe-places:write*']);
  assert.deepEqual(k.permissions.missing.map((m) => `${m.name}:${m.operation}`), ['legacy-universe.badge:manage-and-spend-robux', 'legacy-asset:manage']);
  assert.equal(k.status, 'short');
  // A first key with no account made the one "Default" account (no account picker anywhere).
  assert.equal(u.feature.service.accounts.accounts.length, 1);
  assert.equal(u.feature.service.accounts.active().label, 'Default');
  // Never the value: not in the view, not in keys.json, not in accounts.json, not in Activity.
  assert.doesNotMatch(JSON.stringify(view), new RegExp(SECRET));
  for (const f of ['keys.json', 'accounts.json']) assert.doesNotMatch(fs.readFileSync(path.join(u.dataDir, 'uploads', f), 'utf8'), new RegExp(SECRET));
  assert.doesNotMatch(JSON.stringify(u.activity.list()), new RegExp(SECRET));
  // The check survives a restart (keys.json).
  const again = createKeys({ uploads: u.feature, secrets: u.secrets, dataDir: path.join(u.dataDir, 'uploads'), activity: u.activity, fetch: intro.fetch });
  assert.equal((await again.list()).keys[0].status, 'short');
});

test('a key with every permission its uses need is ok; no uses ticked only shows what it has', async () => {
  const { u, keys } = await setup();
  let view = await keys.add({ value: SECRET, uses: ['image', 'gamepass'] }, u.hub.caller);
  assert.equal(view.keys[0].status, 'ok');
  assert.equal(view.keys[0].label, 'mainaccount', 'no name given: Open Cloud\'s name for it');
  view = await keys.replace(view.keys[0].id, { uses: [] }, u.hub.caller);
  assert.deepEqual(view.keys[0].permissions.missing, []);
  assert.equal(view.keys[0].status, 'ok');
});

test('status words: unchecked, bad, failed, expired, off', async () => {
  assert.equal(keyStatus({ set: false }, null, null), 'missing');
  assert.equal(keyStatus({ set: true }, null, null), 'unchecked');
  const { u, keys } = await setup({ BAD: { status: 401 }, DOWN: { throws: true }, OLD: { body: { ...GOOD, expired: true } }, OFF: { body: { ...GOOD, enabled: false } }, BROKE: { status: 503, body: { message: 'busy' } } });
  const by = {};
  for (const v of ['BAD', 'DOWN', 'OLD', 'OFF', 'BROKE']) {
    const view = await keys.add({ label: v, value: v }, u.hub.caller);
    by[v] = view.keys.find((k) => k.label === v);
  }
  assert.equal(by.BAD.status, 'bad');
  assert.equal(by.BAD.check.error, 'Roblox does not accept this key');
  assert.equal(by.DOWN.status, 'failed');
  assert.match(by.DOWN.check.error, /Could not reach Roblox \(timed out\)/);
  assert.equal(by.OLD.status, 'expired');
  assert.equal(by.OFF.status, 'off');
  assert.equal(by.BROKE.status, 'failed');
  assert.equal(by.BROKE.check.error, 'Roblox answered 503: busy');
  assert.equal(permissionChips(null, []), null);
});

test('replace drops the old check and checks the new value; remove deletes the secret and the check', async () => {
  const { u, keys, intro } = await setup({ OLD: { status: 401 }, [SECRET]: { body: GOOD } });
  let view = await keys.add({ label: 'k', value: 'OLD' }, u.hub.caller);
  const id = view.keys[0].id;
  assert.equal(view.keys[0].status, 'bad');
  view = await keys.replace(id, { value: SECRET }, u.hub.caller);
  assert.deepEqual(intro.calls, ['OLD', SECRET]);
  assert.equal(view.keys[0].id, id, 'same key, new value');
  assert.equal(view.keys[0].status, 'ok');
  // A rename alone keeps the check and asks Roblox nothing.
  view = await keys.replace(id, { label: 'renamed' }, u.hub.caller);
  assert.equal(intro.calls.length, 2);
  assert.equal(view.keys[0].label, 'renamed');
  view = await keys.remove(id, u.hub.caller);
  assert.deepEqual(view.keys, []);
  assert.deepEqual(await u.secrets.names('uploads.account.'), []);
  assert.doesNotMatch(fs.readFileSync(path.join(u.dataDir, 'uploads', 'keys.json'), 'utf8'), new RegExp(id));
  await assert.rejects(keys.check(id), /No such key/);
  await assert.rejects(keys.add({ value: '  ' }, u.hub.caller), /Paste the key/);
});

test('last used: an upload of a kind marks the key that signs it', async () => {
  const { u, keys, tick } = await setup();
  const view = await keys.add({ value: SECRET, uses: ['image'] }, u.hub.caller);
  assert.equal(view.keys[0].lastUsedAt, null);
  tick(60_000);
  const A = u.feature.service.accounts;
  await A.markUsed(A.active(), 'image');
  assert.equal((await keys.list()).keys[0].lastUsedAt, '2026-12-05T12:01:00.000Z');
});

test('the cookie: set (checked with Roblox as it is saved), checked, removed; never the value', async () => {
  const { u, keys } = await setup();
  let view = await keys.list();
  assert.deepEqual(view.cookie, { set: false });
  view = await keys.cookie.set('_|WARNING:-GOOD-COOKIE', u.hub.caller);
  assert.equal(view.cookie.set, true);
  assert.equal(view.cookie.valid, true);
  assert.equal(view.cookie.who, 'Tester');
  assert.doesNotMatch(JSON.stringify(view), /GOOD-COOKIE/);
  view = await keys.cookie.check(u.hub.caller);
  assert.equal(view.cookie.valid, true);
  view = await keys.cookie.remove(u.hub.caller);
  assert.deepEqual(view.cookie, { set: false });
  await assert.rejects(keys.cookie.set(' ', u.hub.caller), /Paste the cookie/);
});

test("the cookie box refuses an obvious non-cookie with one plain line, and takes the value however it was copied (QA 2026-12-06: 'not a cookie' was saved)", async () => {
  const { cookieValue } = await import('../src/features/keys/index.js');
  const real = `_|WARNING:-DO-NOT-SHARE-THIS.--Sharing-this-will-allow-someone-to-log-in-as-you-and-to-steal-your-ROBUX-and-items.|_${'A1'.repeat(300)}`;
  assert.equal(cookieValue(real), real);
  assert.equal(cookieValue(`.ROBLOSECURITY=${real};`), real, 'name=value with a trailing ;');
  assert.equal(cookieValue(`  "${real}"  `), real, 'quoted');
  assert.equal(cookieValue('B'.repeat(120)), 'B'.repeat(120), 'a long token in some future format is still taken (Roblox checks it)');
  for (const bad of ['not a cookie', 'hello', 'x'.repeat(40), `${'x'.repeat(60)} ${'y'.repeat(60)}`]) assert.equal(cookieValue(bad), null, bad);
  const { u, keys } = await setup();
  await assert.rejects(keys.cookie.set('not a cookie', u.hub.caller), /^Error: That doesn't look like a Roblox cookie\. Copy the whole \.ROBLOSECURITY value; it starts with _\|WARNING:$/);
  assert.deepEqual((await keys.list()).cookie, { set: false }, 'nothing saved');
});

test('gateway secrets: what and when, one row per paired machine, never a value or a token hash', async () => {
  const { u, keys } = await setup();
  await u.secrets.set('gateway.adminToken', 'ADMIN-TOKEN-VALUE');
  await u.secrets.set('devices.token.agent.aaaa1111', 'agent');
  await u.secrets.set('devices.token.agent.bbbb2222', 'agent');
  await u.secrets.set('devices.token.igloo.cccc3333', 'igloo');
  const view = await keys.list();
  const what = view.gateway.map((g) => g.what);
  assert.deepEqual(what, ['Dashboard key for this PC', 'Paired device: agent', 'Paired device: igloo']);
  assert.equal(view.gateway.find((g) => g.machine === 'agent').tokens, 2);
  const text = JSON.stringify(view);
  assert.doesNotMatch(text, /ADMIN-TOKEN-VALUE|aaaa1111|bbbb2222|cccc3333/);
});

test('/api/keys: the hub only; adds, checks, replaces, removes through the routes; the cookie routes are not key ids', async () => {
  const intro = introspection({ [SECRET]: { body: GOOD } });
  const g = await startGateway([], { mode: 'full', deps: { fetch: async (url, init) => (url === KEYS_INTROSPECT_URL ? intro.fetch(url, init) : Promise.reject(new Error(`no network (${url})`))) } });
  try {
    assert.equal((await g.api('GET', '/keys', undefined, { as: null })).status, 401);
    let r = await g.api('GET', '/keys');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.keys, []);
    r = await g.api('POST', '/keys', { label: 'Main', value: SECRET, uses: ['image'] });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.keys[0].status, 'ok');
    assert.doesNotMatch(r.text, new RegExp(SECRET));
    const id = r.body.keys[0].id;
    r = await g.api('POST', `/keys/${id}/check`);
    assert.equal(r.status, 200, r.text);
    assert.equal(intro.calls.length, 2);
    r = await g.api('POST', `/keys/${id}`, { label: 'Renamed' });
    assert.equal(r.body.keys[0].label, 'Renamed');
    r = await g.api('POST', '/keys/cookie/check');
    assert.equal(r.status, 400, 'no cookie yet: a plain answer, not a key lookup');
    assert.match(r.body.error, /no cookie/);
    r = await g.api('DELETE', '/keys/cookie');
    assert.equal(r.status, 200);
    assert.equal(r.body.keys.length, 1, 'removing the (absent) cookie left the key alone');
    // Hold by hand and Clear hold: the hub only.
    assert.equal((await g.api('POST', `/keys/${id}/hold`, { reason: 'x' }, { as: null })).status, 401);
    r = await g.api('POST', `/keys/${id}/hold`, { reason: 'testing' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.body.keys[0].status, r.body.keys[0].held.source, r.body.keys[0].held.reason], ['held', 'manual', 'testing']);
    r = await g.api('POST', `/keys/${id}/hold`);
    assert.deepEqual([r.status, r.body.keys[0].held.reason], [200, ''], 'no body: no reason');
    assert.equal((await g.api('POST', '/keys/nope/hold', {})).status, 404);
    r = await g.api('POST', `/keys/${id}/clear-hold`);
    assert.equal(r.body.keys[0].held, null);
    r = await g.api('DELETE', `/keys/${id}`);
    assert.deepEqual(r.body.keys, []);
    r = await g.api('DELETE', '/keys/nope');
    assert.equal(r.status, 404);
  } finally { await g.close(); }
});

test('slots (Alex: "drag and drop a key in for each situation"): one key per slot, one key in many slots; an empty slot refuses and nothing falls through; needs, grantNeeds and the warnings come from the server', async () => {
  const BANDS = { ...GOOD, name: 'altaccount', scopes: [{ name: 'asset', operations: ['read', 'write'] }, { name: 'legacy-asset', operations: ['manage'] }, { name: 'legacy-universe.badge', operations: ['manage-and-spend-robux', 'write'] }] };
  const ALT = { ...GOOD, name: 'MisalignedAgent', authorizedUserId: 333, scopes: [{ name: 'asset', operations: ['read', 'write'] }, { name: 'asset-permissions', operations: ['write'] }] };
  const { u, keys } = await setup({ BANDS: { body: BANDS }, ALT: { body: ALT } });
  let view = await keys.add({ label: 'altaccount', value: 'BANDS', uses: ['audio', 'place', 'badge'] }, u.hub.caller);
  view = await keys.add({ label: 'MisalignedAgent', value: 'ALT', uses: ['image', 'model'] }, u.hub.caller);
  const id = (label) => view.keys.find((k) => k.label === label).id;
  const slot = (v, use) => v.slots.find((s) => s.use === use);
  assert.deepEqual(view.slots.map((s) => s.use), ['image', 'audio', 'model', 'animation', 'gamepass', 'product', 'badge', 'place', 'publish'], 'no Generic or Video slot; Publish apart from Place downloads');
  assert.equal(view.options, undefined, 'no auto-grant switch');
  assert.ok(!view.uses.some((x) => x.id === 'openCloud'));
  const scopes = (list) => list.map((n) => `${n.name}:${n.operation}`);
  assert.deepEqual(scopes(slot(view, 'gamepass').needs), ['game-pass:read', 'game-pass:write']);
  assert.deepEqual(scopes(slot(view, 'product').needs), ['developer-product:read', 'developer-product:write']);
  assert.deepEqual(scopes(slot(view, 'badge').needs), ['legacy-universe.badge:manage-and-spend-robux']);
  assert.deepEqual(scopes(slot(view, 'place').needs), ['legacy-asset:manage']);
  assert.deepEqual(scopes(slot(view, 'publish').needs), ['universe-places:write']);
  assert.deepEqual(scopes(slot(view, 'audio').grantNeeds), ['asset-permissions:write'], 'the grant scope, apart');
  assert.deepEqual(slot(view, 'image').grantNeeds, [], 'images are open use: no grant');
  assert.deepEqual(scopes(slot(view, 'audio').grantMissing), ['asset-permissions:write'], 'altaccount can upload audio but not grant it');
  assert.deepEqual([slot(view, 'audio').status, slot(view, 'audio').warning], ['ok', null]);

  // Empty slots refuse, with why; nothing falls through to another key.
  assert.deepEqual([slot(view, 'product').keyId, slot(view, 'product').status, slot(view, 'product').why], [null, 'none', "no key in the Keys tab's Developer products slot"]);
  assert.equal(await keys.resolve('product'), null);
  assert.equal(await keys.whyNoKey('product'), "no key in the Keys tab's Developer products slot");
  assert.equal(slot(view, 'publish').status, 'none', 'a new key is never put in Publish (or anywhere) by itself');

  // Warn before the pick: MisalignedAgent has no game-pass or developer-product scopes.
  const cand = (v, use, label) => slot(v, use).candidates.find((c) => c.label === label);
  assert.deepEqual([cand(view, 'gamepass', 'MisalignedAgent').ok, cand(view, 'gamepass', 'MisalignedAgent').warning], [false, 'lacks game-pass:read, game-pass:write']);
  assert.equal(cand(view, 'product', 'MisalignedAgent').warning, 'lacks developer-product:read, developer-product:write');
  assert.deepEqual([cand(view, 'image', 'MisalignedAgent').ok, cand(view, 'image', 'MisalignedAgent').warning], [true, null]);
  assert.deepEqual(scopes(cand(view, 'audio', 'MisalignedAgent').grantMissing), []);
  // The pick is allowed and the slot is flagged after.
  view = await keys.assign('gamepass', id('MisalignedAgent'), u.hub.caller);
  assert.deepEqual([slot(view, 'gamepass').status, slot(view, 'gamepass').warning, scopes(slot(view, 'gamepass').missing)], ['missing', 'lacks game-pass:read, game-pass:write', ['game-pass:read', 'game-pass:write']]);
  // The key card's "missing" uses the same list.
  assert.deepEqual(view.keys.find((k) => k.label === 'MisalignedAgent').permissions.missing.map((m) => `${m.name}:${m.operation}`), ['game-pass:read', 'game-pass:write']);

  // A held key: warned before the pick and flagged after (Badges on the held mainaccount, 2026-12-05).
  assert.equal(keys.noteError(id('altaccount'), '403 User is moderated'), true);
  view = await keys.list();
  assert.deepEqual([slot(view, 'badge').status, slot(view, 'badge').warning], ['moderated', 'held: Roblox moderated its account']);
  assert.deepEqual([cand(view, 'badge', 'altaccount').held, cand(view, 'badge', 'altaccount').ok], [true, false]);
  assert.equal(slot(view, 'place').downloadFallback, null, 'no other key can read places');

  // One key per use: pinning Images to altaccount takes it off MisalignedAgent.
  view = await keys.assign('image', id('altaccount'), u.hub.caller);
  assert.deepEqual(view.keys.find((k) => k.label === 'MisalignedAgent').uses, ['model', 'gamepass']);
  view = await keys.assign('image', null, u.hub.caller);
  assert.equal(slot(view, 'image').status, 'none');
  const A = u.feature.service.accounts;
  assert.equal(await A.pick(A.active(), 'image'), null, 'emptied: nothing signs images');

  await assert.rejects(keys.assign('teleport', null, u.hub.caller), /No such use/);
  await assert.rejects(keys.assign('openCloud', null, u.hub.caller), /No such use/, 'the Generic slot is gone');
  await assert.rejects(keys.assign('image', 'nope', u.hub.caller), /No such key/);
});

test("Studio's sign-in only where it truly works: Animations and Images a choice (Animations start on it); Place downloads and Publish say why not; every other slot keys only", async () => {
  const { u, keys } = await setup({ [SECRET]: { body: GOOD } });
  let view = await keys.add({ label: 'main', value: SECRET, uses: ['image'] }, u.hub.caller);
  const id = view.keys[0].id;
  const slot = (v, use) => v.slots.find((s) => s.use === use);
  assert.deepEqual(
    ['status', 'studio', 'studioOnly', 'studioAllowed', 'keyId', 'keyLabel'].map((k) => slot(view, 'animation')[k]),
    ['studio', true, false, true, null, KEYS_STUDIO_SIGN_IN_LABEL], "Animations: on Studio's sign-in by default (KEYS_STUDIO_SIGN_IN_DEFAULT_USES), a key may replace it");
  assert.deepEqual(slot(view, 'animation').needs.map((n) => `${n.name ?? n[0]}:${n.operation ?? n[1]}`).sort(), ['asset:read', 'asset:write'], 'a key needs the Assets API scopes');
  assert.equal(slot(view, 'animation').candidates.length, 1, 'the key is offered');
  assert.equal(slot(view, 'animation').why, null);
  assert.deepEqual([slot(view, 'image').studio, slot(view, 'image').studioOnly, slot(view, 'image').studioAllowed, slot(view, 'image').studioWhy], [false, false, true, null]);
  for (const use of ['audio', 'model', 'gamepass', 'product', 'badge']) assert.equal(slot(view, use).studioAllowed, false, use);
  assert.match(slot(view, 'place').studioWhy, /opening the place in a window/);
  assert.match(slot(view, 'publish').studioWhy, /Publish dialog/);
  view = await keys.assign('animation', id, u.hub.caller);
  assert.deepEqual([slot(view, 'animation').status, slot(view, 'animation').keyId], ['ok', id], 'a key in the Animations slot');
  assert.equal((await keys.resolve('animation')).keyId, id);
  // The default applies once: a restart keeps the key the person picked.
  const restarted = createKeys({ uploads: u.feature, secrets: u.secrets, dataDir: path.join(u.dataDir, 'uploads'), activity: u.activity, fetch: async () => { throw new Error('no check'); } });
  assert.equal((await restarted.resolve('animation'))?.keyId, id, 'not put back on Studio\'s sign-in');
  view = await keys.assign('animation', KEYS_STUDIO_SIGN_IN, u.hub.caller);
  assert.equal(slot(view, 'animation').status, 'studio', 'back on Studio\'s sign-in');
  await assert.rejects(keys.assign('audio', KEYS_STUDIO_SIGN_IN, u.hub.caller), /^Error: Studio has no upload tool for Audio/);
  await assert.rejects(keys.assign('place', KEYS_STUDIO_SIGN_IN, u.hub.caller), /opening the place in a window/);
  await assert.rejects(keys.assign('publish', KEYS_STUDIO_SIGN_IN, u.hub.caller), /Publish dialog/);

  // Images on Studio's sign-in: the key leaves the slot, resolve says no key, viaStudio says Studio; it survives a restart.
  view = await keys.assign('image', KEYS_STUDIO_SIGN_IN, u.hub.caller);
  assert.deepEqual([slot(view, 'image').status, slot(view, 'image').studio, slot(view, 'image').keyId, slot(view, 'image').keyLabel], ['studio', true, null, KEYS_STUDIO_SIGN_IN_LABEL]);
  assert.deepEqual(view.keys[0].uses, []);
  assert.equal(slot(view, 'image').candidates.length, 1, 'the keys are still offered');
  assert.equal(await keys.resolve('image'), null);
  assert.equal(keys.viaStudio('image'), true);
  assert.equal(await keys.whyNoKey('image'), '');
  const again = createKeys({ uploads: u.feature, secrets: u.secrets, dataDir: path.join(u.dataDir, 'uploads'), activity: u.activity });
  assert.equal(again.viaStudio('image'), true);
  // Picking a key again ends it.
  view = await keys.assign('image', id, u.hub.caller);
  assert.deepEqual([slot(view, 'image').studio, slot(view, 'image').keyLabel], [false, 'main']);
  assert.equal(keys.viaStudio('image'), false);
});

test('/api/keys/uses/:use pins and unpins a key; no token, no change; /api/keys/options is gone', async () => {
  const intro = introspection({ [SECRET]: { body: GOOD } });
  const g = await startGateway([], { mode: 'full', deps: { fetch: async (url, init) => (url === KEYS_INTROSPECT_URL ? intro.fetch(url, init) : Promise.reject(new Error(`no network (${url})`))) } });
  try {
    const id = (await g.api('POST', '/keys', { label: 'Main', value: SECRET, uses: [] })).body.keys[0].id;
    let r = await g.api('POST', '/keys/uses/badge', { keyId: id });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.keys[0].uses, ['badge'], 'the first key landed nowhere by itself');
    assert.equal(r.body.slots.find((s) => s.use === 'badge').status, 'missing');
    r = await g.api('POST', '/keys/uses/badge', { keyId: null });
    assert.deepEqual(r.body.keys[0].uses, []);
    assert.equal((await g.api('POST', '/keys/uses/nope', { keyId: id })).status, 400);
    assert.equal((await g.api('POST', '/keys/uses/image', { keyId: 'studio' })).status, 200);
    assert.equal((await g.api('POST', '/keys/uses/publish', { keyId: 'studio' })).status, 400);
    assert.notEqual((await g.api('POST', '/keys/options', { autoGrant: false })).status, 200);
    // Studio's upload_image fetch needs no token (Studio sends none), and an unknown token is a plain 404.
    const once = await g.api('GET', `/uploads/once/${'ab'.repeat(32)}.png`, undefined, { as: null });
    assert.equal(once.status, 404, once.text);
    assert.match(once.text, /No such file/, "answered by the one-time route, not a token refusal");
    // (A device's refusal is in gateway-e2e.test.mjs, on a gateway with that machine.)
    assert.equal((await g.api('POST', '/keys/uses/badge', { keyId: id }, { as: null })).status, 401);
  } finally { await g.close(); }
});

test('a transient read failure never clears holds, permits signing or changes keys', async (t) => {
  const { u, keys } = await setup();
  const id = (await keys.add({ value: SECRET, uses: ['image'] }, u.hub.caller)).keys[0].id;
  await keys.hold(id, 'paused', u.hub.caller);
  const dataDir = path.join(u.dataDir, 'uploads');
  const file = path.join(dataDir, 'keys.json');
  const before = fs.readFileSync(file, 'utf8');
  const read = fs.readFileSync;
  const mock = t.mock.method(fs, 'readFileSync', (name, ...args) => {
    if (name === file) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return read(name, ...args);
  });
  const reloaded = createKeys({ uploads: u.feature, secrets: u.secrets, dataDir, activity: u.activity });
  mock.mock.restore();
  await assert.rejects(reloaded.resolve('image'), /keys.json.*EBUSY/);
  await assert.rejects(reloaded.clearHold(id, u.hub.caller), /keys.json.*restart/);
  const names = await u.secrets.names();
  await assert.rejects(reloaded.screeningEndpoint.set('codex', 'sk-endpoint-VALUE'), /keys.json/);
  await assert.rejects(reloaded.cookie.set('_|WARNING:-GOOD-COOKIE', u.hub.caller), /keys.json/);
  assert.deepEqual(await u.secrets.names(), names);
  assert.throws(() => reloaded.heldUsers(), /keys.json/);
  assert.deepEqual(await reloaded.downloadKeys(null), []);
  assert.ok(u.activity.list().some((e) => /Cannot verify key holds/.test(e.message)));
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('keys.json from before: the auto-grant switch is dropped on load', async () => {
  const { u } = await setup();
  const file = path.join(u.dataDir, 'uploads', 'keys.json');
  fs.writeFileSync(file, JSON.stringify({ checks: {}, holds: {}, options: { autoGrant: false, autoGrantChosen: true } }));
  const k = createKeys({ uploads: u.feature, secrets: u.secrets, dataDir: path.join(u.dataDir, 'uploads'), activity: u.activity });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).options, undefined);
  assert.equal(k.autoGrant, undefined);
  assert.equal(k.setOptions, undefined);
});

test('resolve (Alex: "Keys are set on the hub and can be changed out at any given time"): which key signs a use right now and whose it is, never its value; a key swapped into the slot signs from then on', async () => {
  const ALT = 'ALT-KEY-VALUE-456';
  const { u, keys } = await setup({ [SECRET]: { body: GOOD }, [ALT]: { body: { ...GOOD, name: 'altaccount', authorizedUserId: 222 } } });
  let view = await keys.add({ label: 'Main', value: SECRET, uses: ['image', 'audio'] }, u.hub.caller);
  view = await keys.add({ label: 'Alt', value: ALT, uses: [] }, u.hub.caller);
  const id = (label) => view.keys.find((k) => k.label === label).id;
  assert.equal(view.keys.find((k) => k.label === 'Alt').owner.userId, '222', 'the chip can show whose key it is');
  assert.equal(view.projects, undefined, 'one global set of slots: no per-game keys');

  let r = await keys.resolve('image');
  assert.deepEqual([r.keyId, r.label, r.source, r.owner.userId], [id('Main'), 'Main', 'slot', '111']);
  assert.equal(await keys.resolve('video'), null, 'an empty slot: nothing');
  view = await keys.assign('image', id('Alt'), u.hub.caller);
  r = await keys.resolve('image');
  assert.deepEqual([r.keyId, r.source, r.owner.userId], [id('Alt'), 'slot', '222']);
  assert.deepEqual(view.keys.map((k) => [k.label, k.uses]), [['Main', ['audio']], ['Alt', ['image']]]);
  assert.doesNotMatch(JSON.stringify(r), /KEY-VALUE/);
});

test('downloadKeys and the Place downloads slot: the fallback key is named whenever the slot can\'t download, never a held one', async () => {
  const READ = { ...GOOD, name: 'reader', scopes: [{ name: 'legacy-asset', operations: ['manage'] }] };
  const { u, keys } = await setup({ A: { body: READ }, B: { body: { ...READ, authorizedUserId: 222 } } }); // B: another account's key (a held key holds its whole account)
  let view = await keys.add({ label: 'one', value: 'A', uses: [] }, u.hub.caller);
  view = await keys.add({ label: 'two', value: 'B', uses: [] }, u.hub.caller);
  const place = (v) => v.slots.find((s) => s.use === 'place');
  assert.deepEqual([place(view).status, place(view).downloadFallback?.label], ['none', 'one'], 'empty slot: test copies borrow "one"');
  view = await keys.assign('place', view.keys[0].id, u.hub.caller);
  assert.equal(place(view).downloadFallback, null, 'ok: nothing borrowed');
  keys.noteError(view.keys[0].id, 'User is moderated');
  view = await keys.list();
  assert.deepEqual([place(view).status, place(view).downloadFallback?.label], ['moderated', 'two']);
  assert.deepEqual((await keys.downloadKeys(view.keys[0].id)).map((k) => [k.label, k.apiKey]), [['two', 'B']]);
});

test('a hold by hand (Alex: "let me add holds myself") works exactly like the moderation hold, is marked manual, survives a restart, and only Clear hold lifts it', async () => {
  const READ = { ...GOOD, name: 'reader', scopes: [{ name: 'legacy-asset', operations: ['manage'] }, { name: 'asset', operations: ['read', 'write'] }] };
  const { u, keys } = await setup({ A: { body: READ }, B: { body: { ...READ, authorizedUserId: 222 } } }); // B: another account's key (a held key holds its whole account)
  let view = await keys.add({ label: 'one', value: 'A', uses: ['place', 'image'] }, u.hub.caller);
  view = await keys.add({ label: 'two', value: 'B', uses: [] }, u.hub.caller);
  const one = view.keys[0].id;
  const slot = (v, use) => v.slots.find((s) => s.use === use);
  view = await keys.hold(one, '  lending it to Kim  ', u.hub.caller);
  const card = view.keys.find((k) => k.id === one);
  assert.equal(card.status, 'held');
  assert.deepEqual([card.held.source, card.held.reason, card.held.at], ['manual', 'lending it to Kim', '2026-12-05T12:00:00.000Z']);
  assert.equal(card.held.text, "the key 'one' is on hold (put on hold in Keys: lending it to Kim), so nothing signs with it until the hold is cleared on the key in Keys (Clear hold)");
  // Its slots refuse; Place downloads borrow the other key; the picker warns.
  assert.deepEqual([slot(view, 'image').status, slot(view, 'image').warning], ['held', 'on hold (you)']);
  assert.deepEqual([slot(view, 'place').status, slot(view, 'place').downloadFallback?.label], ['held', 'two']);
  const cand = slot(view, 'badge').candidates.find((c) => c.label === 'one');
  assert.deepEqual([cand.held, cand.ok, cand.warning], [true, false, 'on hold (you)']);
  assert.match((await keys.resolve('image')).held, /^the key 'one' is on hold/);
  assert.deepEqual((await keys.downloadKeys(null)).map((k) => k.label), ['two'], 'never a fallback');
  assert.ok(u.activity.list().some((e) => e.type === 'keys' && /Key one put on hold in Keys: lending it to Kim/.test(e.message)));
  // A later "User is moderated" makes it the moderation hold it now is; holding by hand again leaves that alone.
  assert.equal(keys.noteError(one, '403 User is moderated'), true);
  view = await keys.list();
  assert.deepEqual([view.keys[0].status, view.keys[0].held.source], ['moderated', 'moderated']);
  view = await keys.hold(one, 'mine', u.hub.caller);
  assert.deepEqual([view.keys[0].held.source, view.keys[0].held.reason], ['moderated', '403 User is moderated']);
  await keys.clearHold(one, u.hub.caller);
  // No reason is fine; a refresh keeps the hold; a restart keeps it; only Clear hold lifts it.
  view = await keys.hold(one, undefined, u.hub.caller);
  assert.equal(view.keys[0].held.text, "the key 'one' is on hold (put on hold in Keys), so nothing signs with it until the hold is cleared on the key in Keys (Clear hold)");
  view = await keys.check(one);
  assert.equal(view.keys[0].status, 'held');
  const again = createKeys({ uploads: u.feature, secrets: u.secrets, dataDir: path.join(u.dataDir, 'uploads'), activity: u.activity, fetch: async () => { throw new Error('offline'); }, now: () => Date.now() });
  const reloaded = (await again.list()).keys[0];
  assert.deepEqual([reloaded.status, reloaded.held.source, reloaded.held.reason], ['held', 'manual', '']);
  view = await keys.clearHold(one, u.hub.caller);
  assert.deepEqual([view.keys[0].held, slot(view, 'image').status], [null, 'ok']);
  await assert.rejects(keys.hold('nope', '', u.hub.caller), /No such key/);
});

test('checkOf: a key\'s last check for the gateway\'s own callers, never its value; null before any check', async () => {
  const { u, keys } = await setup({ [SECRET]: { body: GOOD } });
  const view = await keys.add({ label: 'Main', value: SECRET, uses: ['publish'] }, u.hub.caller);
  const c = keys.checkOf(view.keys[0].id);
  assert.deepEqual([c.ok, c.at, c.scopes.map((x) => x.name), c.enabled, c.expired], [true, '2026-12-05T12:00:00.000Z', ['asset', 'game-pass', 'universe-places'], true, false]);
  assert.doesNotMatch(JSON.stringify(c), new RegExp(SECRET));
  assert.equal(keys.checkOf('nope'), null);
});

test('upload_animations with a key in the Animations slot: the Studio serializes, Open Cloud uploads as group_id (or the key\'s owner) through the same approval rule; dry_run sends nothing; the default stays Studio\'s sign-in', async () => {
  const PATHS = ['game.Workspace.Rig.AnimSaves.Walk', 'game.Workspace.Rig.AnimSaves.Run'];
  const TARGET = 'win:studio-1';
  const posts = (u) => u.roblox.calls.filter((c) => c.path === '/assets/v1/assets' && c.method === 'POST');
  const scripts = (u, tag) => u.studio.log.filter((c) => String(c.args.code).includes(tag));

  // The default: Studio's sign-in, as before (the Studio uploads; nothing goes to Open Cloud).
  const { u, keys } = await setup();
  const id = (await keys.add({ label: 'Group key', value: SECRET, uses: [] }, u.hub.caller)).keys[0].id;
  await u.call('upload_animations', { target_studio_id: TARGET, instance_paths: PATHS });
  assert.equal(scripts(u, 'gateway:upload-animation').length, 1);
  assert.equal(posts(u).length, 0);

  await keys.assign('animation', id, u.hub.caller);
  // Dry run: the paths only (no group check in the Studio, the key's group governs), nothing exported or sent.
  const dry = await u.call('upload_animations', { target_studio_id: TARGET, instance_paths: PATHS, group_id: '42', dry_run: true });
  assert.deepEqual([dry.data.ok, dry.data.dry_run, dry.data.route, dry.data.key, dry.data.creatorType, dry.data.creatorId, dry.data.uploaded], [true, true, 'open-cloud', 'Group key', 'Group', 42, 0]);
  assert.equal(dry.data.missingScopes, undefined, 'the key has asset:read and asset:write');
  assert.match(scripts(u, 'gateway:animation-check').at(-1).args.code, /local GROUP_ID = nil/);
  assert.equal(scripts(u, 'gateway:animation-export').length, 0);
  assert.equal(posts(u).length, 0, 'nothing sent');

  // Auto upload (uploads.autoUpload.animations on): one export and one Assets API create per sequence, as the group.
  const r = await u.call('upload_animations', { target_studio_id: TARGET, instance_paths: PATHS, group_id: '42', description: 'Rig moves' });
  assert.equal(r.data.ok, true);
  assert.deepEqual([r.data.route, r.data.creatorType, r.data.creatorId, r.data.uploaded, r.data.failed], ['open-cloud', 'Group', 42, 2, 0]);
  assert.deepEqual(r.data.items.map((i) => [i.name, i.ok, /^rbxassetid:\/\/\d+$/.test(i.reference)]), [['Walk', true, true], ['Run', true, true]]);
  assert.equal(scripts(u, 'gateway:upload-animation').length, 1, 'no CreateAssetAsync in the Studio on the key route');
  assert.equal(scripts(u, 'gateway:animation-export').length, 2);
  const [walk] = posts(u);
  assert.equal(walk.headers['x-api-key'], SECRET);
  assert.deepEqual(JSON.parse(walk.field('request')), { assetType: 'Animation', displayName: 'Walk', description: 'Rig moves', creationContext: { creator: { groupId: '42' } } });
  assert.match(walk.text, /filename="Walk\.rbxm"\r\nContent-Type: model\/x-rbxm\r\n\r\n<roblox!Walk/);

  // No group_id: the key's owner (its check said user 111).
  const mine = await u.call('upload_animations', { target_studio_id: TARGET, instance_paths: [PATHS[0]] });
  assert.deepEqual([mine.data.creatorType, mine.data.creatorId], ['User', 111]);
  assert.deepEqual(JSON.parse(posts(u).at(-1).field('request')).creationContext, { creator: { userId: '111' } });

  // "Lock all uploads" stops both ways that need no approval: nothing exported, nothing sent.
  u.rules.useValues({ global: { 'uploads.locked': true } });
  const byKey = await u.call('upload_animations', { target_studio_id: TARGET, instance_paths: PATHS, group_id: '42' });
  assert.match(byKey.data.error, /^UPLOADS ARE LOCKED/);
  assert.deepEqual([posts(u).length, scripts(u, 'gateway:animation-export').length], [3, 3]);
  await keys.assign('animation', 'studio', u.hub.caller);
  const byStudio = await u.call('upload_animations', { target_studio_id: TARGET, instance_paths: PATHS });
  assert.match(byStudio.data.error, /^UPLOADS ARE LOCKED/);
  assert.equal(scripts(u, 'gateway:upload-animation').length, 1, 'only the one from before the lock');
  u.rules.useValues({ global: {} });
  await keys.assign('animation', id, u.hub.caller);

  // A failed export is that item's error; nothing of it is sent.
  u.studio.exportFails = true;
  const failed = await u.call('upload_animations', { target_studio_id: TARGET, instance_paths: [PATHS[0]], group_id: '42' });
  assert.equal(failed.data.ok, false);
  assert.match(failed.data.items[0].error, /could not serialize/);
  assert.equal(posts(u).length, 3);
  u.studio.exportFails = false;

  // The approval rule holds on this route too: a card, nothing exported or sent until approved.
  const g = await setup(undefined, { values: { global: { 'uploads.autoUpload.animations': false } } });
  const gid = (await g.keys.add({ label: 'Group key', value: SECRET, uses: [] }, g.u.hub.caller)).keys[0].id;
  await g.keys.assign('animation', gid, g.u.hub.caller);
  const p = await g.u.call('upload_animations', { target_studio_id: TARGET, instance_paths: PATHS, group_id: '42' });
  assert.equal(p.data.state, 'pending');
  assert.equal(g.u.feature.api.get(1).fields.find((f) => f.label === 'Uploads as').value, 'group 42 (key Group key, Open Cloud)');
  assert.equal(scripts(g.u, 'gateway:animation-export').length + posts(g.u).length, 0, 'nothing before approval');
  await g.u.feature.api.approve(1, g.u.hub);
  assert.equal(posts(g.u).length, 2);

  // A key without the Assets API scopes: the dry run says so (and the card would warn).
  const bare = await setup({ [SECRET]: { body: { ...GOOD, scopes: [] } } });
  const bid = (await bare.keys.add({ label: 'Bare', value: SECRET, uses: [] }, bare.u.hub.caller)).keys[0].id;
  await bare.keys.assign('animation', bid, bare.u.hub.caller);
  const bareDry = await bare.u.call('upload_animations', { target_studio_id: TARGET, instance_paths: PATHS, group_id: '42', dry_run: true });
  assert.deepEqual(bareDry.data.missingScopes, ['asset:read', 'asset:write']);
  assert.match(bareDry.data.note, /lacks asset:read, asset:write/);

  // An empty slot signs nothing: refused, nothing sent.
  await keys.assign('animation', null, u.hub.caller);
  const none = await u.call('upload_animations', { target_studio_id: TARGET, instance_paths: PATHS, group_id: '42' });
  assert.equal(none.data.ok, false);
  assert.match(none.data.error, /nothing was uploaded/);
  assert.equal(posts(u).length, 3);
});

test("the screening endpoint keys (Codex, Claude Code): set, replaced and removed only through the Keys routes (the hub's), one per engine, kept in the secret store, never shown", async () => {
  const { u, keys } = await setup();
  let view = await keys.list();
  assert.deepEqual(view.screeningEndpoints, { codex: { set: false }, claude: { set: false } });
  u.rules.useValues({ global: { 'screening.codexEndpoint': 'https://proxy.example/v1' } });
  assert.deepEqual((await keys.list()).screeningEndpoints.codex, { set: false, address: true }, 'the page shows where its key goes');
  u.rules.useValues({});
  view = await keys.screeningEndpoint.set('codex', '  sk-endpoint-VALUE  ');
  assert.equal(view.screeningEndpoints.codex.set, true);
  assert.ok(view.screeningEndpoints.codex.setAt);
  assert.deepEqual(view.screeningEndpoints.claude, { set: false }, 'one key per engine');
  assert.equal(await u.secrets.get(SCREENING_ENDPOINT_KEY_SECRETS.codex), 'sk-endpoint-VALUE');
  view = await keys.screeningEndpoint.set('claude', 'sk-claude-VALUE');
  assert.equal(view.screeningEndpoints.claude.set, true);
  assert.equal(await u.secrets.get(SCREENING_ENDPOINT_KEY_SECRETS.claude), 'sk-claude-VALUE');
  assert.doesNotMatch(JSON.stringify(view), /sk-endpoint-VALUE|sk-claude-VALUE/);
  await assert.rejects(keys.screeningEndpoint.set('codex', ' '), /Paste the endpoint's API key/);
  await assert.rejects(keys.screeningEndpoint.set('claude', 'two words'), /no spaces/);
  await assert.rejects(keys.screeningEndpoint.set('gemini', 'sk-x'), (e) => e.status === 400 && /codex or claude/.test(e.message));
  await assert.rejects(keys.screeningEndpoint.set('__proto__', 'sk-x'), (e) => e.status === 400);
  view = await keys.screeningEndpoint.remove('codex');
  assert.deepEqual(view.screeningEndpoints, { codex: { set: false }, claude: view.screeningEndpoints.claude });
  assert.equal(await u.secrets.get(SCREENING_ENDPOINT_KEY_SECRETS.codex), null);
  assert.equal(await u.secrets.get(SCREENING_ENDPOINT_KEY_SECRETS.claude), 'sk-claude-VALUE', 'removing one leaves the other');

  const g = await startGateway([], { mode: 'full' });
  try {
    assert.equal((await g.api('POST', '/keys/screening-endpoint/claude', { value: 'sk-x' }, { as: null })).status, 401);
    let r = await g.api('POST', '/keys/screening-endpoint/claude', { value: 'sk-route-VALUE' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.screeningEndpoints.claude.set, true);
    assert.deepEqual(r.body.screeningEndpoints.codex, { set: false });
    assert.doesNotMatch(r.text, /sk-route-VALUE/);
    assert.deepEqual(r.body.keys, [], 'not an Open Cloud key');
    assert.equal((await g.api('POST', '/keys/screening-endpoint/other', { value: 'sk-x' })).status, 400);
    r = await g.api('DELETE', '/keys/screening-endpoint/claude');
    assert.deepEqual(r.body.screeningEndpoints.claude, { set: false });
  } finally { await g.close(); }
});
