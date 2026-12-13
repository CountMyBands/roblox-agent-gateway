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
import fs from 'node:fs';
import path from 'node:path';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { createFeature as createSignIn } from '../src/features/signIn/index.js';
import { mockMachine, startGateway, tmpDir } from './helpers.mjs';

const HARBOR = 100000000000001;
const LOBBY = 100000000000002;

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

test("the launcher: the relaunch cooldown never holds Alex's own Open click; agents are refused, in v2's shape; a refusal Alex gets carries its reason", async () => {
  const s = await launchWorld({ plan: { kind: 'none' } });
  const first = await s.launch.launcher.open({ machine: 'win', place_id: 9 }, { byUser: true, userClick: true });
  assert.equal(first.status, 'failed');
  // Within the cooldown: an agent is refused, without the dashboard's reason.
  const agent = await s.open({ machine: 'win', place_id: 9 });
  assert.equal(agent.status, 'refused');
  assert.equal(agent.reason, undefined);
  assert.match(agent.message, /rule: Wait before reopening a place that never connected/);
  // Alex's click launches again at once (the user, 2026-12-08), whatever the setting.
  s.rules.useValues({ global: { 'studio.launch.relaunchCooldownMinutes': 1440 } });
  const again = await s.launch.launcher.open({ machine: 'win', place_id: 9 }, { byUser: true, userClick: true });
  assert.notEqual(again.status, 'refused', again.message);
  assert.equal(s.hosts.get('win').launches.length, 2, 'launched again');
  const bad = await s.launch.launcher.open({ machine: 'win', place_id: -1 }, { byUser: true, userClick: true });
  assert.equal(bad.reason, 'launches.STUDIO_LAUNCH_VALIDATE_ARGS');
});

test('places: each servePlaceId with its name and the windows that have it open, hub first; test copies do not count', async () => {
  const opened = [];
  const w = await createRojoWorld({ deps: { openPlace: async (/** @type {*} */ a) => { opened.push(a); return { ok: true, status: 'starting', message: 'starting' }; }, isOpening: (/** @type {string} */ m, /** @type {number} */ id) => m === 'win' && id === LOBBY } });
  const added = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [HARBOR, LOBBY] }) });
  const none = w.feature.api.add({ projectPath: w.project('plain', { name: 'Plain' }) });
  w.studios.add('agent:mine', { name: 'Hollow Game', placeId: HARBOR });
  w.studios.add('win:alex', { name: `Hollow Game (placeId: ${HARBOR})`, placeId: HARBOR });
  w.studios.add('agent:copy', { name: 'Hollow copy', placeId: LOBBY, testCopy: true });
  const list = w.feature.api.listWithPlaces();
  const harbor = list.find((p) => p.id === added.project.id);
  assert.deepEqual(harbor.places, [
    {
      placeId: HARBOR, name: 'Hollow Game', open: true, openOnHub: true, starting: false,
      windows: [
        { target_studio_id: 'win:alex', machine: 'win', machineLabel: 'win label', name: 'Hollow Game' },
        { target_studio_id: 'agent:mine', machine: 'agent', machineLabel: 'agent label', name: 'Hollow Game' },
      ],
    },
    { placeId: LOBBY, name: `Place ${LOBBY}`, open: false, openOnHub: false, starting: true, windows: [] },
  ]);
  assert.deepEqual(list.find((p) => p.id === none.project.id).places, [], 'no servePlaceIds, no places');
  assert.equal(w.feature.api.list()[0].places, undefined, "the plugin API's list is unchanged");
  // A closed place keeps the name it was last seen with.
  w.studios.windows.delete('win:alex');
  w.studios.windows.delete('agent:mine');
  assert.equal(w.feature.api.listWithPlaces().find((p) => p.id === added.project.id).places[0].name, 'Hollow Game');
  assert.equal(opened.length, 0);
});

test('openPlace: already open on the hub answers that window; otherwise the launcher opens it on the hub; refusals pass their reason', async () => {
  /** @type {*} */
  let answer = { ok: true, status: 'starting', message: 'Studio is starting' };
  const calls = [];
  const w = await createRojoWorld({ deps: { openPlace: async (/** @type {*} */ a) => { calls.push(a); return answer; } } });
  const { project } = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [HARBOR] }) });
  w.studios.add('agent:mine', { name: 'Hollow Game', placeId: HARBOR });

  const started = await w.feature.api.openPlace(project.id, { placeId: HARBOR });
  assert.deepEqual(started, { ok: true, outcome: 'starting', alreadyOpen: false, placeId: HARBOR, name: 'Hollow Game', machine: 'win', message: 'Studio is starting' });
  assert.deepEqual(calls, [{ machine: 'win', place_id: HARBOR, wait_seconds: 0 }], 'on the hub, open only elsewhere does not count');

  w.studios.add('win:alex', { name: 'Hollow Game', placeId: HARBOR });
  const already = await w.feature.api.openPlace(project.id, { placeId: String(HARBOR) });
  assert.deepEqual(already, { ok: true, outcome: 'already_open', alreadyOpen: true, placeId: HARBOR, name: 'Hollow Game', machine: 'win', target_studio_id: 'win:alex' });
  assert.equal(calls.length, 1, 'no second window');

  w.studios.windows.delete('win:alex');
  answer = { ok: true, status: 'connected', target_studio_id: 'win:late' };
  assert.equal((await w.feature.api.openPlace(project.id, { placeId: HARBOR })).outcome, 'already_open', 'the launcher found it listed');
  answer = { ok: false, status: 'refused', message: 'Studio on win is signed out.', reason: 'signIn.SIGN_IN_REFUSE_LAUNCHES' };
  assert.deepEqual(await w.feature.api.openPlace(project.id, { placeId: HARBOR }), {
    ok: false, outcome: 'refused', placeId: HARBOR, name: 'Hollow Game', machine: 'win', error: 'Studio on win is signed out.', refused: true, reason: 'signIn.SIGN_IN_REFUSE_LAUNCHES',
  });
  answer = { ok: false, status: 'open_without_mcp', message: 'open, MCP off' };
  const without = await w.feature.api.openPlace(project.id, { placeId: HARBOR });
  assert.deepEqual([without.outcome, without.refused, without.error], ['open_without_mcp', undefined, 'open, MCP off']);

  assert.match((await w.feature.api.openPlace(project.id, { placeId: 1 })).error, /not one of Hollow Game's places/);
  answer = { ok: true, status: 'starting', message: 'Studio is starting' };
  assert.equal((await w.feature.api.openPlace(project.id, {})).placeId, HARBOR, 'no placeId: the only place');
  const two = w.feature.api.add({ projectPath: w.project('two', { name: 'Two', servePlaceIds: [HARBOR, LOBBY] }) }).project;
  assert.match((await w.feature.api.openPlace(two.id, {})).error, /Give placeId/);
  const none = w.feature.api.add({ projectPath: w.project('none', { name: 'None' }) }).project;
  assert.match((await w.feature.api.openPlace(none.id, {})).error, /None has no places/);
  assert.equal((await w.feature.api.openPlace('nope', { placeId: HARBOR })).notFound, true);
});

test('POST /api/rojo/projects/:id/open through the whole gateway: hub only, opens through open_place\'s launcher as Alex, 403 with reason, 404, 400', async (t) => {
  const g = await startGateway([mockMachine('win', { MOCK_STUDIOS: JSON.stringify([{ id: 'alex', name: 'Game' }]), MOCK_ROJO: '1' })], { mode: 'full' });
  t.after(() => g.close());
  const root = fs.mkdtempSync(path.join(tmpDir(), 'game-'));
  const file = path.join(root, 'default.project.json');
  fs.writeFileSync(file, JSON.stringify({ name: 'Game', servePlaceIds: [HARBOR], tree: { $className: 'DataModel' } }));
  const added = await g.api('POST', '/rojo/projects', { projectPath: file });
  assert.equal(added.status, 201, added.text);
  const id = added.body.project.id;

  const list = await g.api('GET', '/rojo/projects');
  assert.equal(list.status, 200, list.text);
  const [place] = list.body.projects.find((p) => p.id === id).places;
  assert.deepEqual([place.placeId, place.name, place.open], [HARBOR, 'Game', false]);

  // The launcher is the launch feature's own: record what it is asked, answer a refusal with its reason.
  const launcher = g.gw.features.launch.launcher;
  const asked = [];
  const real = launcher.open;
  launcher.open = async (args, o) => { asked.push({ args, o }); return { ok: false, status: 'refused', message: 'Studio on win is signed out.', reason: 'signIn.SIGN_IN_REFUSE_LAUNCHES' }; };
  t.after(() => { launcher.open = real; });
  const refused = await g.api('POST', `/rojo/projects/${id}/open`, { placeId: HARBOR });
  assert.equal(refused.status, 403, refused.text);
  assert.deepEqual([refused.body.outcome, refused.body.reason, refused.body.error], ['refused', 'signIn.SIGN_IN_REFUSE_LAUNCHES', 'Studio on win is signed out.']);
  assert.equal(refused.body.refused, undefined, 'the marker is not sent');
  // Alex's own click: the relaunch cooldown never holds it (userClick).
  assert.deepEqual(asked, [{ args: { machine: 'win', place_id: HARBOR, wait_seconds: 0 }, o: { byUser: true, userClick: true } }]);

  const device = (await g.api('POST', '/devices/win/tokens')).body.token;
  assert.equal((await g.api('POST', `/rojo/projects/${id}/open`, { placeId: HARBOR }, { as: device })).status, 403, 'devices may not open places');
  assert.equal((await g.api('POST', '/rojo/projects/nope/open', { placeId: HARBOR })).status, 404);
  assert.equal((await g.api('POST', `/rojo/projects/${id}/open`, { placeId: 5 })).status, 400);
  g.gw.router.mode = 'observe';
  t.after(() => { g.gw.router.mode = 'full'; });
  assert.equal((await g.api('POST', `/rojo/projects/${id}/open`, { placeId: HARBOR })).status, 409, 'watching only');
  assert.equal(asked.length, 1);
});

test('openPlace on a picked machine (the place row\'s Open list): opens there, answers its window when open there, refuses a machine it does not know', async () => {
  const calls = [];
  const w = await createRojoWorld({ deps: { openPlace: async (/** @type {*} */ a) => { calls.push(a); return { ok: true, status: 'starting', message: 'Studio is starting' }; } } });
  const { project } = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [HARBOR] }) });
  w.studios.add('agent:mine', { name: 'Hollow Game', placeId: HARBOR });

  const there = await w.feature.api.openPlace(project.id, { placeId: HARBOR, machine: 'agent' });
  assert.deepEqual([there.outcome, there.machine, there.target_studio_id], ['already_open', 'agent', 'agent:mine'], 'open there: its window');
  assert.equal(calls.length, 0);
  w.studios.windows.delete('agent:mine');
  const opened = await w.feature.api.openPlace(project.id, { placeId: HARBOR, machine: 'agent' });
  assert.deepEqual([opened.outcome, opened.machine], ['starting', 'agent']);
  assert.deepEqual(calls, [{ machine: 'agent', place_id: HARBOR, wait_seconds: 0 }]);
  assert.equal((await w.feature.api.openPlace(project.id, { placeId: HARBOR, machine: '' })).machine, 'win', 'none picked: the hub');
  assert.match((await w.feature.api.openPlace(project.id, { placeId: HARBOR, machine: 'nope' })).error, /No machine 'nope'/);
  assert.equal(calls.length, 2);
});

test('the launcher\'s recentOpens: per machine its last open of any place and of each place, from places opened (not test copies)', async () => {
  const s = await launchWorld();
  assert.equal(s.launch.launcher.recentOpens().size, 0);
  await s.launch.launcher.open({ machine: 'win', place_id: 7 }, { byUser: true });
  const first = s.launch.launcher.recentOpens().get('win');
  assert.ok(first && first.at > 0 && first.places.get(7) === first.at, 'the place and the machine');
  assert.equal(s.launch.launcher.recentOpens().has('agent'), false, 'a machine never used has no entry');
});
