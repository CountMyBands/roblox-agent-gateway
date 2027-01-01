// Projects' Open in Studio: a Rojo project's places (its servePlaceIds) on
// GET /api/rojo/projects, each with its name and the Studios that have it
// open, and POST /api/rojo/projects/:id/open, which opens one on the hub
// through open_place's launcher (gap, never twice; the relaunch cooldown holds
// agents only, never his click) as Alex: the window is his own Studio, so
// agents never take its sync, close or restart it.
// Fakes only (createRojoWorld, the fake place hosts, mock machines): no Studio,
// no Rojo, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { createFeature as createSignIn } from '../src/features/signIn/index.js';

/** The open_place launcher on the fake world (test/launch-open-place.test.mjs's setup). @param {*} [o] */
async function launchWorld(o = {}) {
  const w = await createFakeWorld(o);
  w.router.mode = 'full';
  const signIn = createSignIn({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost } });
  const launch = createLaunch({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, studios: w.studios, signIn: signIn.watch, sleep: w.clock.sleep, findUniverse: async (id) => id * 10 } });
  const open = async (/** @type {*} */ args) => (await launch.tools.find((t) => t.name === 'open_place').handler(args)).structuredContent;
  return { ...w, launch, open };
}

test('the launcher: a place Alex opens is his own Studio (openedAs launched: false), with the same gap and never-twice', async () => {
  const s = await launchWorld();
  const mine = await s.launch.launcher.open({ machine: 'win', place_id: 7 }, { byUser: true });
  assert.equal(mine.status, 'connected', mine.message);
  assert.equal(s.hosts.get('win').launches.length, 1);
  const opened = s.launch.launcher.openedAs(mine.target_studio_id);
  assert.deepEqual([opened.launched, opened.byUser], [false, true], 'agents treat it as the user\'s own Studio');
  // An agent's open_place finds it open: no second window.
  const agent = await s.open({ machine: 'win', place_id: 7 });
  assert.equal(agent.target_studio_id, mine.target_studio_id);
  assert.equal(s.hosts.get('win').launches.length, 1);
  // close_studio refuses it for agents, as any window the gateway did not open.
  const closed = (await s.launch.tools.find((t) => t.name === 'close_studio').handler({ target_studio_id: mine.target_studio_id })).structuredContent;
  assert.equal(closed.ok, false);
  assert.equal(closed.reason, 'not_opened_by_gateway');
});
