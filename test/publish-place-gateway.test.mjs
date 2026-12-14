// publish_place through the whole gateway (createGateway): the real router and MCP endpoint, the real Rojo feature and
// its project store (the build server is one of its projects), its plugin API on its own port, the real test copies,
// launch (Studio's save, Keys' Publish key, the publisher, the universe lookup) and a real git repo with an origin.
// Fakes only at the edges: the Studio windows and place hosts (placeHostFake.js), the Rojo processes (helpers testDeps),
// Studio's own MCP server (mock-studio-backend: save_place) and Roblox (uploads-fakes fakeRoblox: the place download,
// the universe lookup and the publish post). The copy's one-time sync is the plugin's own: the gateway's SyncOnce
// script is answered by asking the hub's plugin API for the project list as that window does (its machine's secret,
// its stamp) and running the plugin's own AutomationApi:syncOnce on the answer under Lune (test/luau/sync-once.luau),
// only Rojo's session standing in. Without Lune on PATH the same checks run in JS (the test says so).
// Two live failures this catches: 3.0.219 passed publish_place the Rojo feature's find/list view instead of its project
// store ("servers.addBuild is not a function"), and 3.0.220's plugin list left the build server out, so the copy's
// plugin found no project by its id ("No Rojo project matches 'build-...'").
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mockMachine, startGateway, textOf, tmpDir } from './helpers.mjs';
import { FakeClock, FakePlaceHost, FakeStudios } from '../src/machines/placeHostFake.js';
import { createStudioAccess } from '../src/features/launch/studios.js';
import { ROJO_GATEWAY_PLUGIN_VERSION, ROJO_PLUGIN_SECRET_HEADER } from '../src/constants/rojo.js';
import { fakeRoblox } from './uploads-fakes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SYNC_ONCE = path.join(HERE, 'luau', 'sync-once.luau');
const AUTOMATION_API = path.join(HERE, '..', 'src', 'features', 'rojo', 'plugin', 'src', 'App', 'AutomationApi.lua');
const LUNE = spawnSync('lune', ['--version'], { windowsHide: true, encoding: 'utf8' }).status === 0;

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
/** @type {*[]} the copy's plugin's SyncOnce runs: the project it was asked for, what it answered, and what ran it */
const syncs = [];
/** @type {string[]} every project id the hub's plugin API listed to the copy's window */
const listedToCopy = [];
/** @type {(studioId: string) => Promise<*>} */
let pluginListOf;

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
    // The copy lands on this machine (the hub, so its sync is on this PC), in a window its Studio MCP lists.
    ['win', new FakePlaceHost({ machine: 'win', clock, studios: windows, disk: true, plan: { windowId: 'copy1' } })],
    ['agent', new FakePlaceHost({ machine: 'agent', os: 'mac', clock, studios: windows })],
  ]);
  g = await startGateway([mockMachine('win', { MOCK_STUDIOS: '[{"id":"copy1","name":"copy"},{"id":"copy2","name":"copy"}]', MOCK_SAVE: '1' }), mockMachine('agent', { MOCK_STUDIOS: '[]' })], {
    mode: 'full',
    values: [
      { rule: 'playtests.allowed', scope: 'machine', target: 'win', value: true },
      { rule: 'playtests.allowed', scope: 'machine', target: 'agent', value: false },
      { rule: 'uploads.publish.placesAgentsCanPublish', value: [String(PLACE)] },
    ],
    deps: {
      fetch: roblox.fetch,
      placeHost: (/** @type {string} */ machine) => hosts.get(machine) ?? null,
      features: {
        launch: { studios: windows, sleep: clock.sleep },
        testCopies: { gitState: async () => ({ commit: 'abc123', branch: 'main', uncommittedFiles: 0 }) },
        // The plugin API on a free port, as the plugin reaches it.
        rojo: { managerPort: 0 },
      },
    },
  });
  // Studio's save is the gateway's own (save_place through the window's Studio MCP), not the fake windows'.
  const studioAccess = createStudioAccess({ router: g.gw.router, rules: g.gw.rules, placeOf: () => null });
  windows.save = (/** @type {string} */ fullId) => studioAccess.save(fullId);

  const rojo = /** @type {*} */ (g.gw.features.rojo);
  const secret = await rojo.pluginSecrets.issue('win');
  /** The project list the hub's plugin API gives this window (POST /api/plugin/projects, as Gateway.projects() asks). @param {string} studioId */
  const pluginList = async (studioId) => {
    const r = await fetch(`http://127.0.0.1:${rojo.manager.port()}/api/plugin/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [ROJO_PLUGIN_SECRET_HEADER]: secret },
      body: JSON.stringify({ session: 's-copy', machine: 'win', placeId: 0, place: 'copy', studioId, pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION }),
    });
    assert.equal(r.status, 200);
    return r.json();
  };
  /**
   * The window's plugin answering the gateway's SyncOnce script (rojo/luau.js connectScript): its own syncOnce, on the
   * list the hub gives it. @param {*} args
   */
  const plugin = async (args) => {
    const code = String(args.code);
    const call = /SyncOnce:Invoke\(("(?:\\.|[^"\\])*"), \{ start = false, timeout = [\d.]+, host = ("(?:\\.|[^"\\])*"|nil), port = (\d+|nil), copyOf = copyOf \}\)/.exec(code);
    const copyOf = /local copyOf = (\d+)/.exec(code)?.[1];
    assert.ok(call && copyOf, 'the SyncOnce script');
    const [project, host, port] = [JSON.parse(call[1]), call[2] === 'nil' ? '' : JSON.parse(call[2]), call[3]];
    const answer = await pluginList(args.target_studio_id);
    listedToCopy.push(...answer.projects.map((/** @type {*} */ p) => p.id));
    /** @type {*} */
    let out;
    if (LUNE) {
      const file = path.join(fs.mkdtempSync(path.join(tmpDir(), 'plugin-')), 'answer.json');
      fs.writeFileSync(file, JSON.stringify(answer));
      const run = spawnSync('lune', ['run', SYNC_ONCE, AUTOMATION_API, file, project, copyOf, host, port], { windowsHide: true, encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr);
      out = { ...JSON.parse(run.stdout.trim().split('\n').pop() ?? '{}'), by: 'lune' };
    } else {
      // The plugin's checks in JS (AutomationApi.findProject by id, the place it serves, running, the address).
      const p = answer.projects.find((/** @type {*} */ x) => x.id === project);
      out = !p ? { ok: false, error: `No Rojo project matches '${project}'` }
        : !(p.placeIds ?? []).includes(Number(copyOf)) ? { ok: false, error: `${p.name} does not serve place ${copyOf}` }
          : p.state !== 'running' ? { ok: false, error: `Project '${p.name}' is ${p.state}` }
            : { ok: true, result: { added: 1, updated: 0, removed: 0, unapplied: 0 }, baseUrl: `http://${host || p.host || 'localhost'}:${port || p.port}`, placeId: Number(copyOf) };
      out.by = 'js';
    }
    syncs.push({ project, ...out });
    const text = out.ok ? JSON.stringify({ ...out.result, pluginVersion: 5 }) : `ROJO_ERROR: ${out.error}`;
    return { content: [{ type: 'text', text }], isError: false };
  };
  const forward = g.gw.router.forward.bind(g.gw.router);
  g.gw.router.forward = async (/** @type {string} */ name, /** @type {*} */ args, /** @type {*} */ o) => (
    name === 'execute_luau' && String(args?.code).includes('local action = "syncOnce"') ? plugin(args) : forward(name, args, o));
  pluginListOf = pluginList;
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

test('publish_place dry_run through the gateway: a build server in the Rojo store, a fresh copy synced from it, saved, read back from its machine, closed; nothing posted', async (t) => {
  const r = await g.call('publish_place', { project: 'Hollow Game', commit: pushed.slice(0, 10), build_label: 'Build 1', dry_run: true, intent: 'Dry run of Build 1' });
  const out = json(r);
  assert.equal(out.ok, true, textOf(r));
  assert.equal(out.dry_run, true);
  assert.equal(out.commit, pushed);
  assert.equal(out.place_id, PLACE);
  assert.equal(out.universe_id, UNIVERSE);
  assert.equal(out.machine, 'win');
  assert.equal(out.would_publish, true);
  assert.ok(out.bytes > 0);
  const [added, removed] = builds;
  assert.match(added, /^add build-/);
  assert.equal(removed, `remove ${added.slice('add '.length)}`, 'the build server is gone after');
  const buildId = added.slice('add '.length);
  assert.equal(syncs.length, 1);
  const [run] = syncs;
  assert.equal(run.project, buildId, 'the copy was synced from the build server, not the project');
  assert.equal(run.ok, true, `the plugin's SyncOnce (${run.by}): ${run.error}`);
  assert.equal(run.placeId, PLACE, "Rojo's place check gets the copy's source place");
  assert.match(run.baseUrl, /^http:\/\/localhost:\d+$/);
  assert.ok(listedToCopy.includes(buildId), 'the hub listed the build server to the copy syncing it');
  if (!LUNE) t.diagnostic('lune is not on PATH: the plugin\'s checks ran in JS, not its own Luau');
  assert.ok(!roblox.calls.some((c) => c.method === 'POST' && c.path.endsWith('/versions')), 'nothing was posted');
  assert.equal((await g.api('GET', '/devices-map')).body.testCopies.length, 0, 'the copy is closed');
});

test('publish_place through the gateway posts the saved file with the Publish key and answers the version; History has it', async () => {
  builds.length = 0;
  syncs.length = 0;
  hosts.get('win').plan.windowId = 'copy2';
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
  assert.equal(syncs.length, 1);
  assert.equal(syncs[0].ok, true, syncs[0].error);
});

test('publish_place through the gateway refuses a place off the list, before any build', async () => {
  builds.length = 0;
  g.gw.store.set({ by: 'test', rule: 'uploads.publish.placesAgentsCanPublish', value: [] });
  const out = json(await g.call('publish_place', { project: 'Hollow Game', commit: pushed, intent: 'Publish' }));
  assert.equal(out.ok, false);
  assert.match(out.error, /not on Places agents can publish/);
  assert.deepEqual(builds, []);
  // Once the copies' syncs are over, no window is offered a build server.
  assert.ok(!(await pluginListOf('win:copy1')).projects.some((/** @type {*} */ p) => String(p.id).startsWith('build-')));
});
