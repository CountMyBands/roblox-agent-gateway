// ROJO_SYNC_PREFER_HUB_WINDOW with rojo.syncOrder (2026-12-07: the hub user's Studio first, else whichever Studio has
// the game open, else open it on the hub; the same for every game): rojo_connect without target_studio_id picks a Studio of the game on the first machine in rojo.syncOrder
// that has one (empty: the hub first), with no dashboard pick needed, never a test copy; with none open it syncs
// nothing and says to open it on the first machine of that order. A project already syncing stays where it is. The
// order is a setting: no machine is named in code. Rojo, the plugin and Studio are fakes (src/features/rojo/fakes.js).
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRojoWorld } from '../src/features/rojo/fakes.js';

const HOLLOW = 555;

/** Hollow Game hosted on the hub, 'win'; a second PC through its app. @param {[string, *][]} windows @param {*} [values] */
async function world(windows, values) {
  const w = await createRojoWorld({ machines: [{ id: 'win' }, { id: 'den', remote: true }], ...(values ? { values } : {}) });
  for (const [id, o] of windows) w.studios.add(id, o);
  const { project } = w.feature.api.add({ projectPath: w.project('hollow', { name: 'Hollow Game', servePlaceIds: [HOLLOW] }) });
  return { ...w, id: project.id };
}

test("no window named, default order: the hub's Studio of the game first, even when another machine has it open too; a test copy never", async () => {
  const w = await world([
    ['win:copy', { name: 'Hollow Game copy', placeId: HOLLOW, testCopy: true }],
    ['den:pc', { name: 'Hollow Game', placeId: HOLLOW }],
    ['win:other', { name: 'Sim', placeId: 777 }],
    ['win:own', { name: 'Hollow Game', placeId: HOLLOW }],
  ]);
  const r = await w.call('rojo_connect', { project: 'Hollow Game' });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.value.target_studio_id, 'win:own');
  assert.equal(w.feature.leases.holderOf(w.id).studioId, 'win:own');
  assert.ok(w.decisions().some((d) => d.constant === 'rojo.ROJO_SYNC_PREFER_HUB_WINDOW' && /^Picked win:own .*\(sync order: 'win', 'den'\)$/.test(d.summary)));
});

test("the hub doesn't have the game open: another machine's Studio that does syncs, with no dashboard pick", async () => {
  const w = await world([
    ['win:other', { name: 'Sim', placeId: 777 }],
    ['den:pc', { name: 'Hollow Game', placeId: HOLLOW }],
  ]);
  const r = await w.call('rojo_connect', { project: 'Hollow Game' });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.value.target_studio_id, 'den:pc');
  assert.equal(w.feature.leases.holderOf(w.id).link, 'appTunnel');
});

test('rojo.syncOrder: a listed machine comes before the hub; the tool text and the none-open answer follow it', async () => {
  const values = { global: { 'rojo.syncOrder': ['den'] } };
  const both = await world([['win:own', { name: 'Hollow Game', placeId: HOLLOW }], ['den:pc', { name: 'Hollow Game', placeId: HOLLOW }]], values);
  assert.equal((await both.call('rojo_connect', { project: 'Hollow Game' })).value.target_studio_id, 'den:pc');
  const desc = both.router.tools().find((t) => t.name === 'rojo_connect').description;
  assert.match(desc, /trying machines in this order: 'den', then 'win'\./);

  const none = await world([], values);
  const r = await none.call('rojo_connect', { project: 'Hollow Game' });
  assert.equal(r.isError, true);
  assert.match(r.text, /Open it on 'den' with open_place \(place_id 555\)/);
});

test("rojo.syncOrder skips machines whose Studios may not sync, and an empty order is today's (hub first)", async () => {
  const w = await world([['win:own', { name: 'Hollow Game', placeId: HOLLOW }], ['den:pc', { name: 'Hollow Game', placeId: HOLLOW }]],
    { global: { 'rojo.syncOrder': ['den', 'win'] }, machines: { den: { 'rojo.maySync': 'no' } } });
  assert.deepEqual(w.feature.sync.syncOrder(), ['win']);
  assert.equal((await w.call('rojo_connect', { project: 'Hollow Game' })).value.target_studio_id, 'win:own');
  const plain = await world([]);
  assert.deepEqual(plain.feature.sync.syncOrder(), ['win', 'den']);
});

test('no Studio has the game open: nothing syncs, and the answer says to open it on the first machine (the hub by default)', async () => {
  const w = await world([['win:copy', { name: 'Hollow Game copy', placeId: HOLLOW, testCopy: true }]]);
  const r = await w.call('rojo_connect', { project: 'Hollow Game' });
  assert.equal(r.isError, true);
  assert.match(r.text, /No Studio has Hollow Game open, so nothing was synced\. Open it on 'win' with open_place \(place_id 555\), then call rojo_connect again without target_studio_id\./);
  assert.equal(w.feature.leases.holderOf(w.id), null);
  assert.equal(w.studios.scripts.length, 0);
});

test("a project already syncing stays where it is when the hub's Studio opens later (Move here moves it)", async () => {
  const w = await world([['den:pc', { name: 'Hollow Game', placeId: HOLLOW }]]);
  assert.equal((await w.call('rojo_connect', { project: 'Hollow Game' })).value.target_studio_id, 'den:pc');
  w.studios.add('win:own', { name: 'Hollow Game', placeId: HOLLOW });
  const again = await w.call('rojo_connect', { project: 'Hollow Game' });
  assert.equal(again.isError, false, again.text);
  assert.equal(again.value.target_studio_id, 'den:pc');
  assert.match(again.value.note, /^Already syncing into .*; left there\.$/);
  assert.equal(w.feature.leases.holderOf(w.id).studioId, 'den:pc');
});

test('disconnect and status still need a window', async () => {
  const w = await world([['win:own', { name: 'Hollow Game', placeId: HOLLOW }]]);
  assert.match((await w.call('rojo_connect', { action: 'status' })).text, /status needs target_studio_id/);
  assert.match((await w.call('rojo_connect', { action: 'disconnect' })).text, /disconnect needs target_studio_id/);
});
