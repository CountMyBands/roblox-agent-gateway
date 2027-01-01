// The window panel's Publish (src/features/launch/publish.js, userActions.js):
// the key's permission check through Open Cloud introspection, the save →
// download → Place Publishing flow on fakes, and every refusal. Nothing here
// reaches Roblox.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { createPublisher } from '../src/features/launch/publish.js';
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
