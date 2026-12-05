// The Keys tab (the user, 2026-12-05): every secret in one place, never a value.
// Keys and the cookie live on the uploads account; a key's check is Open
// Cloud's introspection answer (a fake fetch here); the gateway's own secrets
// are listed by what and when. The /api/keys routes are the hub's only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createKeys, permissionChips, keyStatus } from '../src/features/keys/index.js';
import { KEYS_INTROSPECT_URL, KEYS_STUDIO_SIGN_IN, KEYS_STUDIO_SIGN_IN_LABEL } from '../src/constants/accounts.js';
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
    { name: 'game-pass', operations: ['write'], universeIds: ['*'] },
  ],
};

async function setup(byKey = { [SECRET]: { body: GOOD } }, o = {}) {
  let now = Date.parse('2026-12-05T12:00:00Z');
  const u = await makeUploads({ now: () => now, ...o });
  const intro = introspection(byKey);
  const keys = createKeys({ uploads: u.feature, secrets: u.secrets, dataDir: path.join(u.dataDir, 'uploads'), activity: u.activity, fetch: intro.fetch, now: () => now });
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
  assert.deepEqual(k.permissions.granted.map((g) => `${g.name}:${g.operations.join('/')}${g.limited ? '*' : ''}`), ['asset:read/write', 'game-pass:write', 'universe-places:write*']);
  assert.deepEqual(k.permissions.missing.map((m) => `${m.name}:${m.operation}`), ['legacy-universe.badge:write', 'legacy-asset:manage']);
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
  view = await keys.cookie.set('GOOD-COOKIE', u.hub.caller);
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
    r = await g.api('DELETE', `/keys/${id}`);
    assert.deepEqual(r.body.keys, []);
    r = await g.api('DELETE', '/keys/nope');
    assert.equal(r.status, 404);
  } finally { await g.close(); }
});

test('slots (the user: "drag and drop a key in for each situation"): one key per slot, one key in many slots; a dropped key that lacks a scope is flagged, not refused; an empty slot takes the Generic key only when it has the scopes, else "no key" with why', async () => {
  const BANDS = { ...GOOD, name: 'altaccount', scopes: [{ name: 'asset', operations: ['read', 'write'] }, { name: 'game-pass', operations: ['write'], universeIds: ['42'] }] };
  const ALL = { ...GOOD, scopes: [...GOOD.scopes, { name: 'legacy-asset', operations: ['manage'] }, { name: 'developer-product', operations: ['write'] }] };
  const { u, keys } = await setup({ ALL: { body: ALL }, BANDS: { body: BANDS } });
  let view = await keys.add({ label: 'mainaccount', value: 'ALL', uses: ['image', 'place'] }, u.hub.caller);
  view = await keys.add({ label: 'altaccount', value: 'BANDS', uses: ['gamepass'] }, u.hub.caller);
  const id = (label) => view.keys.find((k) => k.label === label).id;
  const slot = (v, use) => v.slots.find((s) => s.use === use);
  assert.deepEqual(view.slots.map((s) => s.use), ['image', 'audio', 'video', 'model', 'animation', 'gamepass', 'product', 'badge', 'place', 'openCloud']);
  assert.deepEqual([slot(view, 'image').keyLabel, slot(view, 'image').status, slot(view, 'image').fallback], ['mainaccount', 'ok', false]);
  assert.deepEqual([slot(view, 'place').status, slot(view, 'gamepass').keyLabel], ['ok', 'altaccount']);
  assert.deepEqual([slot(view, 'video').keyId, slot(view, 'video').status, slot(view, 'video').why], [null, 'none', 'no key in the video slot, and the Generic Open Cloud slot is empty'], 'every key is in a slot, so nothing signs Video');

  // A drop that lacks a scope is allowed and flagged.
  view = await keys.assign('badge', id('altaccount'), u.hub.caller);
  assert.equal(slot(view, 'badge').keyLabel, 'altaccount');
  assert.equal(slot(view, 'badge').status, 'missing');
  assert.deepEqual(slot(view, 'badge').missing, [{ name: 'legacy-universe.badge', operation: 'write' }]);

  // One key per use: pinning Images to altaccount takes it off mainaccount.
  view = await keys.assign('image', id('altaccount'), u.hub.caller);
  assert.equal(slot(view, 'image').keyLabel, 'altaccount');
  assert.deepEqual(view.keys.find((k) => k.label === 'mainaccount').uses, ['place']);
  const A = u.feature.service.accounts;
  assert.equal((await A.pick(A.active(), 'image')).label, 'altaccount', 'uploads sign with what the slot shows');

  // A key in no slot signs nothing (no implicit fallback).
  view = await keys.assign('place', null, u.hub.caller);
  assert.deepEqual(view.keys.find((k) => k.label === 'mainaccount').uses, []);
  assert.deepEqual([slot(view, 'place').keyId, slot(view, 'place').status], [null, 'none']);
  assert.equal(await A.keyFor(A.active(), 'place'), '', 'and its uploads are refused');

  // The Generic key covers the gaps it has the scopes for, and only those.
  view = await keys.assign('openCloud', id('altaccount'), u.hub.caller);
  assert.deepEqual([slot(view, 'video').keyLabel, slot(view, 'video').fallback, slot(view, 'video').fallbackFrom, slot(view, 'video').status], ['altaccount', true, 'generic', 'ok']);
  assert.deepEqual([slot(view, 'place').keyId, slot(view, 'place').status], [null, 'none'], 'altaccount has no place scopes');
  assert.equal(slot(view, 'place').why, 'no key in the place slot, and the Generic Open Cloud key "altaccount" lacks legacy-asset:manage, universe-places:write');
  assert.equal(await A.whyNoKey(A.active(), 'place'), slot(view, 'place').why);

  await assert.rejects(keys.assign('teleport', null, u.hub.caller), /No such use/);
  await assert.rejects(keys.assign('image', 'nope', u.hub.caller), /No such key/);
});

test("Studio's sign-in (the user's rule, answer 3): Animations go only through it, fixed, and take no key; a key slot never takes it; the empty Generic slot is it", async () => {
  const { u, keys } = await setup({ [SECRET]: { body: GOOD } });
  let view = await keys.add({ label: 'main', value: SECRET, uses: ['image'] }, u.hub.caller);
  const id = view.keys[0].id;
  const slot = (v, use) => v.slots.find((s) => s.use === use);
  assert.deepEqual(
    ['status', 'studio', 'studioOnly', 'keyId', 'keyLabel'].map((k) => slot(view, 'animation')[k]),
    ['studio', true, true, null, KEYS_STUDIO_SIGN_IN_LABEL], 'Animations: Studio\'s sign-in, fixed');
  assert.match(slot(view, 'animation').why, /^Animations upload only through Studio's sign-in/);
  assert.deepEqual([slot(view, 'image').studio, slot(view, 'image').studioOnly], [false, false]);
  await assert.rejects(keys.assign('animation', id, u.hub.caller), /Animations upload only through Studio's sign-in/);
  view = await keys.assign('animation', KEYS_STUDIO_SIGN_IN, u.hub.caller);
  assert.equal(slot(view, 'animation').status, 'studio', 'picking it again changes nothing');
  await assert.rejects(keys.assign('image', KEYS_STUDIO_SIGN_IN, u.hub.caller), /^Error: Studio has no upload tool for Images/);
  assert.equal(slot(await keys.list(), 'image').keyLabel, 'main', 'the key stays');
  view = await keys.assign('openCloud', KEYS_STUDIO_SIGN_IN, u.hub.caller);
  assert.deepEqual([slot(view, 'openCloud').status, slot(view, 'openCloud').studio], ['studio', true]);
});

test('/api/keys/uses/:use pins and unpins a key; no token, no change', async () => {
  const intro = introspection({ [SECRET]: { body: GOOD } });
  const g = await startGateway([], { mode: 'full', deps: { fetch: async (url, init) => (url === KEYS_INTROSPECT_URL ? intro.fetch(url, init) : Promise.reject(new Error(`no network (${url})`))) } });
  try {
    const id = (await g.api('POST', '/keys', { label: 'Main', value: SECRET, uses: [] })).body.keys[0].id;
    let r = await g.api('POST', '/keys/uses/badge', { keyId: id });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.keys[0].uses, ['openCloud', 'badge'], 'the first key, in no slot, filled the Generic slot');
    assert.equal(r.body.slots.find((s) => s.use === 'badge').status, 'missing');
    r = await g.api('POST', '/keys/uses/badge', { keyId: null });
    assert.deepEqual(r.body.keys[0].uses, ['openCloud']);
    assert.equal((await g.api('POST', '/keys/uses/nope', { keyId: id })).status, 400);
    // (A device's refusal is in gateway-e2e.test.mjs, on a gateway with that machine.)
    assert.equal((await g.api('POST', '/keys/uses/badge', { keyId: id }, { as: null })).status, 401);
  } finally { await g.close(); }
});

test('the Generic Open Cloud slot (the user, 2026-12-05): empty, its calls keep Studio\'s sign-in; a key dragged in signs them, and every upload slot left empty falls back to it', async () => {
  const { u, keys, tick } = await setup();
  let view = await keys.add({ label: 'my generic key', value: SECRET, uses: ['image'] }, u.hub.caller);
  const slot = (v) => v.slots.find((s) => s.use === 'openCloud');
  assert.deepEqual([slot(view).label, slot(view).generic, slot(view).status, slot(view).keyId], ['Generic Open Cloud', true, 'studio', null]);
  assert.equal(await keys.genericKey(), null, 'empty: Studio\'s sign-in');
  assert.ok(view.uses.some((x) => x.id === 'openCloud' && x.label === 'Generic Open Cloud'));

  // Any key may also go in the generic slot.
  const id = view.keys[0].id;
  view = await keys.assign('openCloud', id, u.hub.caller);
  assert.deepEqual(view.keys[0].uses, ['image', 'openCloud']);
  assert.deepEqual([slot(view).keyLabel, slot(view).status], ['my generic key', 'ok']);
  tick(60_000);
  const g = await keys.genericKey();
  assert.deepEqual([g.keyId, g.label, g.apiKey, g.scopes.map((s) => s.name), g.at], [id, 'my generic key', SECRET, ['asset', 'game-pass', 'universe-places'], '2026-12-05T12:00:00.000Z'], 'with its last check');
  assert.equal((await keys.list()).keys[0].lastUsedAt, '2026-12-05T12:01:00.000Z');
  assert.doesNotMatch(JSON.stringify(await keys.list()), new RegExp(SECRET), 'the value never reaches a view');

  // Images emptied: it falls back to the Generic key (use slot -> Generic -> Studio's sign-in for non-upload calls only).
  view = await keys.assign('image', null, u.hub.caller);
  assert.deepEqual(view.keys[0].uses, ['openCloud']);
  const A = u.feature.service.accounts;
  assert.equal((await A.pick(A.active(), 'image'))?.id, id, 'uploads sign with it');
  const img = view.slots.find((s) => s.use === 'image');
  assert.deepEqual([img.keyId, img.fallback, img.fallbackFrom], [id, true, 'generic'], 'the empty slot shows what it falls back to');
  assert.equal((await keys.resolve('image')).source, 'generic');
  // Out of the Generic slot too, it is in no slot and signs nothing.
  view = await keys.assign('openCloud', null, u.hub.caller);
  assert.deepEqual([view.slots.find((s) => s.use === 'image').status, slot(view).status], ['none', 'studio'], 'the Generic slot itself never falls back to a key');
  assert.equal(await A.pick(A.active(), 'image'), null);
});

test('resolve (the user: "Keys are set on the hub and can be changed out at any given time"): which key signs a use right now and whose it is, never its value; a key swapped into the slot signs from then on', async () => {
  const ALT = 'ALT-KEY-VALUE-456';
  const { u, keys } = await setup({ [SECRET]: { body: GOOD }, [ALT]: { body: { ...GOOD, name: 'altaccount', authorizedUserId: 222 } } });
  let view = await keys.add({ label: 'Main', value: SECRET, uses: ['image', 'audio'] }, u.hub.caller);
  view = await keys.add({ label: 'Alt', value: ALT, uses: ['openCloud'] }, u.hub.caller);
  const id = (label) => view.keys.find((k) => k.label === label).id;
  assert.equal(view.keys.find((k) => k.label === 'Alt').owner.userId, '222', 'the chip can show whose key it is');
  assert.equal(view.projects, undefined, 'one global set of slots: no per-game keys');

  let r = await keys.resolve('image');
  assert.deepEqual([r.keyId, r.label, r.source, r.owner.userId], [id('Main'), 'Main', 'slot', '111']);
  assert.deepEqual([(await keys.resolve('openCloud')).keyId, (await keys.resolve('openCloud')).source], [id('Alt'), 'slot']);
  assert.deepEqual([(await keys.resolve('video')).keyId, (await keys.resolve('video')).source], [id('Alt'), 'generic'], 'an empty upload slot: the Generic key, which has its scopes');
  assert.equal(await keys.resolve('badge'), null, 'but not for Badges: it lacks legacy-universe.badge:write');
  assert.equal(await keys.whyNoKey('badge'), 'no key in the badge slot, and the Generic Open Cloud key "Alt" lacks legacy-universe.badge:write');
  assert.equal(await keys.whyNoKey('image'), '');
  // The alt dragged into Images: from now on it signs them (an upload still waiting reads this when it runs),
  // Main keeps Audio and the alt keeps Generic: one key fills many slots, each slot has one key.
  view = await keys.assign('image', id('Alt'), u.hub.caller);
  r = await keys.resolve('image');
  assert.deepEqual([r.keyId, r.source, r.owner.userId], [id('Alt'), 'slot', '222']);
  assert.deepEqual(view.keys.map((k) => [k.label, k.uses]), [['Main', ['audio']], ['Alt', ['openCloud', 'image']]]);
  assert.doesNotMatch(JSON.stringify(r), /KEY-VALUE/);

  await keys.remove(id('Alt'), u.hub.caller);
  assert.equal(await keys.resolve('openCloud'), null, 'no generic key: Studio\'s sign-in');
  assert.equal(await keys.whyNoKey('openCloud'), "the Generic Open Cloud slot is empty: Studio's sign-in is used");
});

test('checkOf: a key\'s last check for the gateway\'s own callers, never its value; null before any check', async () => {
  const { u, keys } = await setup({ [SECRET]: { body: GOOD } });
  const view = await keys.add({ label: 'Main', value: SECRET, uses: ['openCloud'] }, u.hub.caller);
  const c = keys.checkOf(view.keys[0].id);
  assert.deepEqual([c.ok, c.at, c.scopes.map((x) => x.name), c.enabled, c.expired], [true, '2026-12-05T12:00:00.000Z', ['asset', 'game-pass', 'universe-places'], true, false]);
  assert.doesNotMatch(JSON.stringify(c), new RegExp(SECRET));
  assert.equal(keys.checkOf('nope'), null);
});
