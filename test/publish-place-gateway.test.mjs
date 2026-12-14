// publish_place through the whole gateway (createGateway): the real router and MCP endpoint, the real Rojo feature and
// its project store (the build server is one of its projects), the real test copies, launch, Keys and publisher, and a
// real git repo with an origin. Fakes only at the edges: the Studio windows and place hosts (placeHostFake.js), the
// Rojo processes (helpers testDeps), the Studio plugin's one-time sync (the Rojo sync object's copySync), and Roblox
// (uploads-fakes fakeRoblox: the place download, the universe lookup and the publish post). A dependency wired to the wrong object fails here (3.0.219 passed publish_place the Rojo
// feature's find/list view instead of its project store: "servers.addBuild is not a function").
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { mockMachine, startGateway, textOf, tmpDir } from './helpers.mjs';
import { FakeClock, FakePlaceHost, FakeStudios } from '../src/machines/placeHostFake.js';
import { fakeRoblox } from './uploads-fakes.mjs';

const PLACE = 555;
const UNIVERSE = 777;

/** @type {Awaited<ReturnType<typeof startGateway>>} */
let g;
let roblox;
/** @type {FakeStudios} */
let windows;
/** @type {Map<string, FakePlaceHost>} */
let hosts;
let pushed = '';
/** @type {string[]} the Rojo store's build servers added and removed */
const builds = [];
/** @type {string[]} what the Studio plugin's sync was asked to sync, by project id */
const synced = [];

/** git in a folder, no window. @param {string} cwd @param {string[]} args */
const git = (cwd, args) => execFileSync('git', ['-c', 'user.name=Tester', '-c', 'user.email=tester@example.invalid', ...args], { cwd, windowsHide: true, encoding: 'utf8' }).trim();

/** A game repo pushed to its own bare origin; answers its project file. */
function gameRepo() {
  const root = fs.mkdtempSync(path.join(tmpDir(), 'publish-'));
  const bare = path.join(root, 'origin.git');
  fs.mkdirSync(bare);
  git(bare, ['init', '--bare', '--quiet', '-b', 'main']);
  const work = path.join(root, 'Hollow-Game');
  git(root, ['clone', '--quiet', bare, work]);
  fs.mkdirSync(path.join(work, 'src', 'shared'), { recursive: true });
  fs.writeFileSync(path.join(work, 'src', 'shared', 'Main.lua'), 'return "build"\n');
  fs.writeFileSync(path.join(work, 'default.project.json'), JSON.stringify({ name: 'Hollow Game', servePlaceIds: [PLACE], tree: { $className: 'DataModel', ReplicatedStorage: { Shared: { $path: 'src/shared' } } } }));
  git(work, ['add', '-A']);
  git(work, ['commit', '--quiet', '-m', 'Build 1']);
  git(work, ['push', '--quiet', 'origin', 'HEAD:main']);
  git(work, ['remote', 'set-head', 'origin', 'main']);
  pushed = git(work, ['rev-parse', 'HEAD']);
  return path.join(work, 'default.project.json');
}

before(async () => {
  roblox = fakeRoblox();
  roblox.routes.places = (/** @type {*} */ call) => {
    if (call.host === 'apis.roblox.com' && call.path.startsWith('/asset-delivery-api/')) {
      return new Response(JSON.stringify({ location: `https://cdn.test/place/${call.path.split('/').pop()}` }), { headers: { 'content-type': 'application/json' } });
    }
    if (call.host === 'cdn.test') return new Response(Buffer.from('<roblox! the saved place: enough bytes to be a place>'));
    if (call.host === 'apis.roblox.com' && call.path === `/universes/v1/places/${PLACE}/universe`) {
      return new Response(JSON.stringify({ universeId: UNIVERSE }), { headers: { 'content-type': 'application/json' } });
    }
    if (call.host === 'apis.roblox.com' && call.path === `/universes/v1/${UNIVERSE}/places/${PLACE}/versions`) {
      return new Response(JSON.stringify({ versionNumber: 42 }), { headers: { 'content-type': 'application/json' } });
    }
    return undefined;
  };
  const clock = new FakeClock();
  windows = new FakeStudios();
  hosts = new Map([
    ['win', new FakePlaceHost({ machine: 'win', clock, studios: windows, disk: true })],
    ['agent', new FakePlaceHost({ machine: 'agent', os: 'mac', clock, studios: windows })],
  ]);
  g = await startGateway([mockMachine('win', { MOCK_STUDIOS: '[]' }), mockMachine('agent', { MOCK_STUDIOS: '[]' })], {
    mode: 'full',
    values: [
      { rule: 'playtests.allowed', scope: 'machine', target: 'agent', value: true },
      { rule: 'playtests.allowed', scope: 'machine', target: 'win', value: false },
      { rule: 'uploads.publish.placesAgentsCanPublish', value: [String(PLACE)] },
    ],
    deps: {
      fetch: roblox.fetch,
      placeHost: (/** @type {string} */ machine) => hosts.get(machine) ?? null,
      features: {
        launch: { studios: windows, sleep: clock.sleep },
        testCopies: { gitState: async () => ({ commit: 'abc123', branch: 'main', uncommittedFiles: 0 }) },
      },
    },
  });
  // The edges: the Studio plugin's one-time sync answers as it does when it applied everything.
  const rojo = /** @type {*} */ (g.gw.features.rojo);
  rojo.sync.copySync = async (/** @type {*} */ o) => { synced.push(o.project.id); return { ok: true, method: 'test sync' }; };
  // Watch the real store's build servers come and go (the calls go through unchanged).
  const store = rojo.servers;
  const add = store.addBuild.bind(store);
  const remove = store.removeBuild.bind(store);
  store.addBuild = (/** @type {string} */ file) => { const out = add(file); builds.push(`add ${out.project?.id ?? out.error}`); return out; };
  store.removeBuild = async (/** @type {string} */ id) => { builds.push(`remove ${id}`); return remove(id); };

  const added = await g.api('POST', '/rojo/projects', { projectPath: gameRepo(), start: true });
  assert.equal(added.status, 201, added.text);
  const key = await g.api('POST', '/keys', { label: 'Main', value: 'KEY-PUBLISH', uses: ['place', 'publish'] });
  assert.equal(key.status, 200, key.text);
});
after(async () => { await g?.close(); });

const json = (/** @type {*} */ r) => JSON.parse(textOf(r));

test('publish_place dry_run through the gateway: a build server in the Rojo store, a fresh copy synced from it, saved, read back from its machine, closed; nothing posted', async () => {
  const r = await g.call('publish_place', { project: 'Hollow Game', commit: pushed.slice(0, 10), build_label: 'Build 1', dry_run: true, intent: 'Dry run of Build 1' });
  const out = json(r);
  assert.equal(out.ok, true, textOf(r));
  assert.equal(out.dry_run, true);
  assert.equal(out.commit, pushed);
  assert.equal(out.place_id, PLACE);
  assert.equal(out.universe_id, UNIVERSE);
  assert.equal(out.machine, 'agent');
  assert.equal(out.would_publish, true);
  assert.ok(out.bytes > 0);
  const [added, removed] = builds;
  assert.match(added, /^add build-/);
  assert.equal(removed, `remove ${added.slice('add '.length)}`, 'the build server is gone after');
  assert.deepEqual(synced, [added.slice('add '.length)], 'the copy was synced from the build server, not the project');
  assert.ok(!roblox.calls.some((c) => c.method === 'POST' && c.path.endsWith('/versions')), 'nothing was posted');
  assert.equal((await g.api('GET', '/devices-map')).body.testCopies.length, 0, 'the copy is closed');
});

test('publish_place through the gateway posts the saved file with the Publish key and answers the version; History has it', async () => {
  builds.length = 0;
  synced.length = 0;
  const r = await g.call('publish_place', { project: 'Hollow Game', commit: pushed, build_label: 'Build 1', intent: 'Publish Build 1' });
  const out = json(r);
  assert.equal(out.ok, true, textOf(r));
  assert.equal(out.version, 42);
  const post = roblox.calls.find((c) => c.path === `/universes/v1/${UNIVERSE}/places/${PLACE}/versions`);
  assert.equal(post?.headers['x-api-key'], 'KEY-PUBLISH');
  assert.equal(post?.query, '?versionType=Published');
  // The fake records a Uint8Array body as String() of it: its bytes joined by commas.
  const sent = Buffer.from(String(post?.text).split(',').map(Number));
  assert.equal(sent.length, out.bytes, 'the file read back from the machine is what went up');
  assert.ok(sent.toString('latin1').startsWith('<roblox!'));
  const events = (await g.activity()).filter((e) => e.type === 'place-published');
  assert.equal(events.length, 1);
  assert.equal(events[0].commit, pushed);
  assert.match(events[0].message, /Published Hollow Game Build 1 .* to place 555 as version 42/);
});

test('publish_place through the gateway refuses a place off the list, before any build', async () => {
  builds.length = 0;
  g.gw.store.set({ by: 'test', rule: 'uploads.publish.placesAgentsCanPublish', value: [] });
  const out = json(await g.call('publish_place', { project: 'Hollow Game', commit: pushed, intent: 'Publish' }));
  assert.equal(out.ok, false);
  assert.match(out.error, /not on Places agents can publish/);
  assert.deepEqual(builds, []);
});
