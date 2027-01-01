// ROJO_SYNC_FOLLOWS_REOPENED_WINDOW: a window whose place is closed and opened again comes back under a new Studio id,
// and its sync follows it there, still the same person's. Anything less certain moves nothing.
// 2026-12-08 02:31:57Z: the user reopened a place on the hub; its sync stayed down, the lease naming the closed window,
// until an agent connected the new window by hand.
// Fakes only: never touches a real Studio or machine.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS } from '../src/constants/rojo.js';

const PLACE = 100000000000002;
const OTHER_PLACE = 100000000000003;
const settle = () => new Promise((r) => setTimeout(r, 20)); // not-a-rule: lets the follow's connect finish
const POLL_MS = 3000; // not-a-rule: time between two looks at the Studio list in these tests

/** Jungle Base synced into the user's own window 'win:old', with one look at the list behind it. @param {*} t */
async function world(t, { by = 'user' } = {}) {
  const w = await createRojoWorld({});
  w.studios.add('win:old', { name: 'Jungle Base', placeId: PLACE });
  const jb = w.feature.api.add({ projectPath: w.project('jungle-base', { name: 'Jungle Base', servePlaceIds: [PLACE] }) }).project;
  await w.feature.start();
  t.after(() => w.feature.stop());
  const own = w.feature.servers.find(jb.id).project;
  const r = await w.feature.sync.connect({ target: { fullId: 'win:old', machine: 'win' }, project: own, by, timeoutSeconds: 5 });
  assert.equal(r.error, undefined, r.error);
  w.clock.advance((ROJO_GATEWAY_PLUGIN_CONNECT_GRACE_SECONDS + 1) * 1000);
  w.feature.sync.sweep();
  /** The next look at the list, after the follow (if any) has connected. */
  const look = async () => { w.clock.advance(POLL_MS); w.feature.sync.sweep(); await settle(); };
  const holder = () => w.feature.leases.holderOf(jb.id);
  const connects = (id) => w.studios.scripts.filter((s) => s.fullId === id && s.action === 'connect').length;
  return { ...w, jb, look, holder, connects };
}

test('the place closed and opened again: the sync moves to the new window, still the user\'s, and connects there once', async (t) => {
  const w = await world(t);
  w.studios.windows.delete('win:old');
  w.studios.add('win:new', { name: 'Jungle Base', placeId: PLACE });
  await w.look();
  assert.equal(w.holder()?.studioId, 'win:new');
  assert.equal(w.holder()?.by, 'user', 'kept as the user\'s own sync');
  assert.equal(w.connects('win:new'), 1);
  assert.equal(w.studios.windows.get('win:new')?.connected, w.jb.id);
  const moved = w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_FOLLOWS_REOPENED_WINDOW');
  assert.equal(moved.length, 1);
  assert.match(moved[0].summary, /was closed and its place opened again as Jungle Base: Jungle Base now syncs there/);
  await w.look();
  assert.equal(w.connects('win:new'), 1, 'connected once, never again by this rule');
});

test('the new window can come a look later than the old one left', async (t) => {
  const w = await world(t);
  w.studios.windows.delete('win:old');
  await w.look();
  assert.equal(w.holder()?.studioId, 'win:old', 'no new window yet: nothing moves');
  w.studios.add('win:new', { name: 'Jungle Base', placeId: PLACE });
  await w.look();
  assert.equal(w.holder()?.studioId, 'win:new');
});

test('nothing moves when it is not certain: a window that was already open, two new ones, a test copy, another place', async (t) => {
  await t.test('a window of the place that was open before the old one closed', async (tt) => {
    const w = await world(tt);
    w.studios.add('win:also', { name: 'Jungle Base', placeId: PLACE });
    await w.look();
    w.studios.windows.delete('win:old');
    await w.look();
    assert.equal(w.holder()?.studioId, 'win:old');
    assert.equal(w.connects('win:also'), 0);
  });
  await t.test('two new windows of the place', async (tt) => {
    const w = await world(tt);
    w.studios.windows.delete('win:old');
    w.studios.add('win:a', { name: 'Jungle Base', placeId: PLACE });
    w.studios.add('win:b', { name: 'Jungle Base', placeId: PLACE });
    await w.look();
    assert.equal(w.holder()?.studioId, 'win:old');
  });
  await t.test('a test copy, and a window of another place', async (tt) => {
    const w = await world(tt);
    w.studios.windows.delete('win:old');
    w.studios.add('win:copy', { name: 'Jungle Base (test copy)', placeId: PLACE, testCopy: true });
    w.studios.add('win:lab', { name: 'Lab', placeId: OTHER_PLACE });
    await w.look();
    assert.equal(w.holder()?.studioId, 'win:old');
    assert.equal(w.connects('win:copy') + w.connects('win:lab'), 0);
  });
});

test('the old window only dropped off the list for a moment: the lease stays with it', async (t) => {
  const w = await world(t);
  w.studios.windows.delete('win:old');
  await w.look();
  w.studios.add('win:old', { name: 'Jungle Base', placeId: PLACE });
  await w.look();
  assert.equal(w.holder()?.studioId, 'win:old');
  assert.equal(w.decisions().filter((d) => d.constant === 'rojo.ROJO_SYNC_FOLLOWS_REOPENED_WINDOW').length, 0);
});
