// ROJO_SYNC_PREFER_HUB_WINDOW (the user 2026-12-07: "it should prefer to pick mine, but if i dont have it open and igloo
// does it should just sync there. if no one has it open prefer opening mine. goes for all games cause im the hub"):
// rojo_connect without target_studio_id picks the hub's Studio of the game, else one with it open on another machine
// (no dashboard pick needed), never a test copy; with none open it syncs nothing and says to open it on the hub.
// A project already syncing stays where it is. Rojo, the plugin and Studio are fakes (src/features/rojo/fakes.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRojoWorld } from '../src/features/rojo/fakes.js';

const HARBOR = 555;

/** Hollow Game hosted on the hub, 'win'; Second PC over SSH. @param {[string, *][]} windows */
async function world(windows) {
  const w = await createRojoWorld({ machines: [{ id: 'win' }, { id: 'igloo', remote: true }] });
  for (const [id, o] of windows) w.studios.add(id, o);
  const { project } = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [HARBOR] }) });
  return { ...w, id: project.id };
}

test("no window named: the user's hub Studio of the game first, even when a second user has it open too; a test copy never", async () => {
  const w = await world([
    ['win:copy', { name: 'Hollow Game copy', placeId: HARBOR, testCopy: true }],
    ['igloo:pc', { name: 'Hollow Game', placeId: HARBOR }],
    ['win:other', { name: 'Sim', placeId: 777 }],
    ['win:alex', { name: 'Hollow Game', placeId: HARBOR }],
  ]);
  const r = await w.call('rojo_connect', { project: 'Hollow Game' });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.value.target_studio_id, 'win:alex');
  assert.equal(w.feature.leases.holderOf(w.id).studioId, 'win:alex');
  assert.ok(w.decisions().some((d) => d.constant === 'rojo.ROJO_SYNC_PREFER_HUB_WINDOW' && /Picked win:alex .*the hub/.test(d.summary)));
});

test("the hub doesn't have the game open: a second user's Studio that does syncs, with no dashboard pick", async () => {
  const w = await world([
    ['win:other', { name: 'Sim', placeId: 777 }],
    ['igloo:pc', { name: 'Hollow Game', placeId: HARBOR }],
  ]);
  const r = await w.call('rojo_connect', { project: 'Hollow Game' });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.value.target_studio_id, 'igloo:pc');
  assert.equal(w.feature.leases.holderOf(w.id).link, 'sshTunnel');
});

test('no Studio has the game open: nothing syncs, and the answer says to open it on the hub', async () => {
  const w = await world([['win:copy', { name: 'Hollow Game copy', placeId: HARBOR, testCopy: true }]]);
  const r = await w.call('rojo_connect', { project: 'Hollow Game' });
  assert.equal(r.isError, true);
  assert.match(r.text, /No Studio has Hollow Game open, so nothing was synced\. Open it on the hub, 'win', with open_place \(place_id 555\), then call rojo_connect again without target_studio_id\./);
  assert.equal(w.feature.leases.holderOf(w.id), null);
  assert.equal(w.studios.scripts.length, 0);
});

test("a project already syncing stays where it is when the user's Studio opens later (Move here moves it)", async () => {
  const w = await world([['igloo:pc', { name: 'Hollow Game', placeId: HARBOR }]]);
  assert.equal((await w.call('rojo_connect', { project: 'Hollow Game' })).value.target_studio_id, 'igloo:pc');
  w.studios.add('win:alex', { name: 'Hollow Game', placeId: HARBOR });
  const again = await w.call('rojo_connect', { project: 'Hollow Game' });
  assert.equal(again.isError, false, again.text);
  assert.equal(again.value.target_studio_id, 'igloo:pc');
  assert.match(again.value.note, /^Already syncing into .*; left there\.$/);
  assert.equal(w.feature.leases.holderOf(w.id).studioId, 'igloo:pc');
});

test('disconnect and status still need a window', async () => {
  const w = await world([['win:alex', { name: 'Hollow Game', placeId: HARBOR }]]);
  assert.match((await w.call('rojo_connect', { action: 'status' })).text, /status needs target_studio_id/);
  assert.match((await w.call('rojo_connect', { action: 'disconnect' })).text, /disconnect needs target_studio_id/);
});
