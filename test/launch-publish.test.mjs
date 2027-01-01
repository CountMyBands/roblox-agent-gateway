// The window panel's Publish (src/features/launch/publish.js, userActions.js):
// the key's permission check through Open Cloud introspection, the save →
// download → Place Publishing flow on fakes, and every refusal. Nothing here
// reaches Roblox.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { createPublisher, keyMayPublish } from '../src/features/launch/publish.js';
import { STUDIO_USER_ACTION_TEXTS } from '../src/constants/launches.js';

const PLACE = Buffer.from('<roblox!\x89\xff\r\n\x1a\n binary place bytes');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A fake Open Cloud: introspection (with or without universe-places write) and Place Publishing. */
function fakeCloud({ scopes = [{ name: 'universe-places', operations: ['write'] }], introspect = 200, publish = 200 } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    calls.push({ method: init.method ?? 'GET', path: u.pathname, query: u.search, headers: init.headers ?? {}, body: init.body });
    if (u.pathname === '/api-keys/v1/introspect') return introspect === 200 ? json({ name: 'k', scopes, enabled: true, expired: false }) : json({ message: 'down' }, introspect);
    const m = /^\/universes\/v1\/(\d+)\/places\/(\d+)\/versions$/.exec(u.pathname);
    if (m && init.method === 'POST') return publish === 200 ? json({ versionNumber: 42 }) : json({ errors: [{ message: 'Forbidden' }] }, publish);
    return json({ message: 'no route' }, 404);
  };
  return { fetch, calls, scopes };
}

test('keyMayPublish: universe-places Write, for this game or every game ("*"); a key that is off or expired', () => {
  assert.equal(keyMayPublish({ scopes: [{ name: 'universe-places', operations: ['write'] }] }, 77), 'yes', 'no universeIds: not limited');
  assert.equal(keyMayPublish({ scopes: [{ name: 'universe-places', operations: ['write'], universeIds: ['*'] }] }, 77), 'yes');
  assert.equal(keyMayPublish({ scopes: [{ name: 'universe-places', operations: ['write'], universeIds: ['12', '77'] }] }, 77), 'yes');
  assert.equal(keyMayPublish({ scopes: [{ name: 'universe-places', operations: ['write'], universeIds: ['12'] }] }, 77), 'notThisGame');
  assert.equal(keyMayPublish({ scopes: [{ name: 'universe-places', operations: ['write'], universeIds: ['12'] }] }), 'yes', 'game unknown: the permission only');
  assert.equal(keyMayPublish({ scopes: [{ name: 'universe-places', operations: ['read'] }] }, 77), 'no');
  assert.equal(keyMayPublish({ scopes: [{ name: 'asset', operations: ['read', 'write'] }] }, 77), 'no');
  assert.equal(keyMayPublish({ scopes: ['universe-places:write'] }, 77), 'yes');
  assert.equal(keyMayPublish({ enabled: false, scopes: [{ name: 'universe-places', operations: ['write'] }] }, 77), 'off');
  assert.equal(keyMayPublish({ expired: true, scopes: [{ name: 'universe-places', operations: ['write'] }] }, 77), 'off');
  assert.equal(keyMayPublish({}), 'no');
});

test("whyNot: no key, a key without the permission (one reason naming it and where), a key that may; Open Cloud is asked every time, never an earlier answer", async () => {
  const none = createPublisher({ fetch: fakeCloud().fetch, key: async () => '', download: async () => ({ bytes: PLACE }) });
  assert.equal(await none.whyNot(), STUDIO_USER_ACTION_TEXTS.publishNoKey);

  const readOnly = fakeCloud({ scopes: [{ name: 'universe-places', operations: ['read'] }] });
  const p = createPublisher({ fetch: readOnly.fetch, key: async () => 'KEY-A', download: async () => ({ bytes: PLACE }) });
  assert.equal(await p.whyNot(), STUDIO_USER_ACTION_TEXTS.publishNeedsScope);
  assert.match(STUDIO_USER_ACTION_TEXTS.publishNeedsScope, /universe-places Write.*create\.roblox\.com/);
  assert.deepEqual(JSON.parse(readOnly.calls[0].body), { apiKey: 'KEY-A' });
  // The permission is added at Roblox a moment later: the next check sees it at once.
  readOnly.scopes.splice(0, 1, { name: 'universe-places', operations: ['read', 'write'] });
  assert.equal(await p.whyNot(), null);
  assert.equal(readOnly.calls.length, 2, 'asked again, not served from an earlier answer');

  const ok = createPublisher({ fetch: fakeCloud().fetch, key: async () => 'KEY-B', download: async () => ({ bytes: PLACE }) });
  assert.equal(await ok.whyNot(), null);
  const down = createPublisher({ fetch: fakeCloud({ introspect: 503 }).fetch, key: async () => 'KEY-C', download: async () => ({ bytes: PLACE }) });
  assert.equal(await down.whyNot(), null, "a key that can't be asked leaves the button on: Roblox's own answer decides");
});

test('publish posts the downloaded saved version to Place Publishing as Published, signed with the key', async () => {
  const cloud = fakeCloud();
  const downloaded = [];
  const p = createPublisher({ fetch: cloud.fetch, key: async () => 'KEY-P', download: async (placeId) => { downloaded.push(placeId); return { bytes: PLACE }; } });
  const out = await p.publish({ placeId: 5, universeId: 77 });
  assert.deepEqual(out, { ok: true, version: 42, bytes: PLACE.length });
  assert.deepEqual(downloaded, [5]);
  const post = cloud.calls.find((c) => c.method === 'POST' && c.path.startsWith('/universes/'));
  assert.equal(post.path, '/universes/v1/77/places/5/versions');
  assert.equal(post.query, '?versionType=Published');
  assert.equal(post.headers['x-api-key'], 'KEY-P');
  assert.equal(post.headers['content-type'], 'application/octet-stream', 'a binary .rbxl');
  assert.deepEqual(Buffer.from(post.body), PLACE);

  const xml = createPublisher({ fetch: cloud.fetch, key: async () => 'KEY-P', download: async () => ({ bytes: Buffer.from('<roblox xmlns:xmime="x" version="4">') }) });
  await xml.publish({ placeId: 5, universeId: 77 });
  assert.equal(cloud.calls.at(-1).headers['content-type'], 'application/xml', 'an .rbxlx');

  const refused = createPublisher({ fetch: fakeCloud({ publish: 403 }).fetch, key: async () => 'KEY-P', download: async () => ({ bytes: PLACE }) });
  const no = await refused.publish({ placeId: 5, universeId: 77 });
  assert.equal(no.ok, false);
  assert.match(no.error, /^HTTP 403: Forbidden \(The key needs universe-places Write/);
  const noDownload = createPublisher({ fetch: cloud.fetch, key: async () => 'KEY-P', download: async () => { throw new Error('HTTP 403: no access'); } });
  assert.match((await noDownload.publish({ placeId: 5, universeId: 77 })).error, /saved version could not be downloaded \(HTTP 403: no access\)/);
});

async function setup({ cloud = fakeCloud(), key = 'KEY-P', universe = 77 } = {}) {
  const w = await createFakeWorld();
  w.router.mode = 'full';
  const holders = new Map();
  const publisher = createPublisher({ fetch: cloud.fetch, key: async () => key, download: async () => ({ bytes: PLACE }) });
  const launch = createLaunch({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, studios: w.studios, sleep: w.clock.sleep, findUniverse: async () => universe, playtestHolder: (id) => holders.get(id) ?? null, publisher } });
  const posts = () => cloud.calls.filter((c) => c.method === 'POST' && c.path.startsWith('/universes/'));
  return { ...w, launch, holders, cloud, posts, run: (id, a) => launch.userActions.run(id, a), check: (id) => launch.userActions.check(id), mine: () => w.activity.list().filter((e) => e.type === 'studio-action') };
}

test("Publish saves the window first, then publishes it; Activity records it as the user's", async () => {
  const s = await setup();
  s.studios.add('win', { id: 'mine', name: 'Hollow Game (placeId: 5)', placeId: 5 });
  assert.deepEqual(await s.check('win:mine'), { publish: { off: null }, restart: { off: null } });
  const r = await s.run('win:mine', 'publish');
  assert.deepEqual(r, { ok: true, message: 'Published Hollow Game (version 42)', version: 42 });
  assert.deepEqual(s.studios.saved, ['win:mine'], 'saved first');
  assert.equal(s.posts().length, 1);
  assert.equal(s.posts()[0].path, '/universes/v1/77/places/5/versions');
  assert.deepEqual(s.mine().map((e) => [e.by, e.message]), [['you', 'Published Hollow Game (version 42)']]);
});

test('Publish refuses, and publishes nothing: a file, an unknown place, a playtest, a failed save, a key without the permission', async () => {
  const s = await setup();
  s.studios.add('win', { id: 'file', name: 'Obby.rbxl', placeId: 9 });
  assert.equal((await s.check('win:file')).publish.off, 'Opened from a file, not from Roblox');
  assert.match((await s.run('win:file', 'publish')).error, /^Could not publish Obby\.rbxl: Opened from a file/);
  s.studios.add('win', { id: 'blank', name: 'Untitled' });
  assert.equal((await s.check('win:blank')).publish.off, 'Not a published place');
  s.studios.add('win', { id: 'mine', name: 'Hollow Game (placeId: 5)', placeId: 5 });
  s.studios.get('win:mine').mode = 'Play';
  const playing = await s.run('win:mine', 'publish');
  assert.deepEqual([playing.needsConfirm, playing.reason, s.studios.saved], [true, 'playtest_running', []], 'it asks before it stops a playtest');
  s.studios.get('win:mine').mode = 'Edit';
  s.studios.get('win:mine').saveStatus = 'NeedsUserAction';
  assert.match((await s.run('win:mine', 'publish')).error, /^Could not publish Hollow Game: Studio is waiting for someone at that machine/);
  assert.equal(s.posts().length, 0, 'nothing reached Place Publishing');
  assert.ok(s.mine().every((e) => e.failed), 'each refusal is in Activity');

  const otherGame = await setup({ cloud: fakeCloud({ scopes: [{ name: 'universe-places', operations: ['write'], universeIds: ['12'] }] }) });
  otherGame.studios.add('win', { id: 'mine', name: 'Hollow Game (placeId: 5)', placeId: 5 });
  assert.equal((await otherGame.check('win:mine')).publish.off, STUDIO_USER_ACTION_TEXTS.publishNotThisGame, 'Write on other games only');
  assert.equal(otherGame.posts().length, 0);

  const scoped = await setup({ cloud: fakeCloud({ scopes: [{ name: 'asset', operations: ['write'] }] }) });
  scoped.studios.add('win', { id: 'mine', name: 'Hollow Game (placeId: 5)', placeId: 5 });
  assert.equal((await scoped.check('win:mine')).publish.off, STUDIO_USER_ACTION_TEXTS.publishNeedsScope);
  assert.match((await scoped.run('win:mine', 'publish')).error, /needs universe-places Write/);
  assert.deepEqual(scoped.studios.saved, [], 'not even saved');
  const keyless = await setup({ key: '' });
  keyless.studios.add('win', { id: 'mine', name: 'Hollow Game (placeId: 5)', placeId: 5 });
  assert.equal((await keyless.check('win:mine')).publish.off, "No key in the Keys tab's Publish slot");
});

test("Roblox busy (409 \"Server is busy\", Jungle Base 2026-12-05): calm, nothing published, never retried by itself; Roblox's words kept for Technical", async () => {
  const BUSY = 'Save failed. Server is busy and unable to process your upload request. Please try again in a couple minutes.';
  const cloud = fakeCloud();
  const base = cloud.fetch;
  cloud.fetch = async (url, init = {}) => (/\/places\/\d+\/versions$/.test(new URL(String(url)).pathname) && init.method === 'POST'
    ? (cloud.calls.push({ method: 'POST', path: new URL(String(url)).pathname, headers: init.headers ?? {} }), json({ errors: [{ message: BUSY }] }, 409))
    : base(url, init));
  const s = await setup({ cloud });
  s.studios.add('win', { id: 'jb', name: 'Jungle Base (placeId: 5)', placeId: 5 });
  const r = await s.run('win:jb', 'publish');
  assert.deepEqual(r, { ok: false, error: STUDIO_USER_ACTION_TEXTS.publishBusy, busy: true, technical: `HTTP 409: ${BUSY}` });
  assert.doesNotMatch(r.error, /HTTP|409/, 'no status code in the words Alex reads');
  assert.equal(s.posts().length, 1, 'tried once, never again by itself');
  const [e] = s.mine();
  assert.deepEqual([e.message, e.failed, e.detail.technical], [STUDIO_USER_ACTION_TEXTS.publishBusy, undefined, `HTTP 409: ${BUSY}`], 'Activity: calm, not a failure');

  // Any other refusal stays a failure (red): a 403 is something to fix.
  const denied = await setup({ cloud: fakeCloud({ publish: 403 }) });
  denied.studios.add('win', { id: 'jb', name: 'Jungle Base (placeId: 5)', placeId: 5 });
  const d = await denied.run('win:jb', 'publish');
  assert.equal(d.busy, undefined);
  assert.match(d.error, /^Could not publish Jungle Base: HTTP 403/);
});
