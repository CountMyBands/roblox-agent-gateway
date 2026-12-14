// publish_place through the whole gateway (createGateway): the real router and MCP endpoint, the real Rojo feature and
// its project store (the build server is one of its projects, read for its tree), the real test copies' download,
// launch (Keys' Publish key, the publisher, the universe lookup), the real merge module and a real git repo with an
// origin. Fakes only at the edges: the Rojo processes (helpers testDeps), the programs the merge runs (`rojo build` and
// Lune: toolRun writes what each would), the build server's HTTP tree (readTree) and Roblox (uploads-fakes fakeRoblox:
// the place download, the universe lookup and the publish post). No Studio and no test copy take part.
// A live failure this catches: 3.0.219 passed publish_place the Rojo feature's find/list view instead of its project
// store ("servers.addBuild is not a function").
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { mockMachine, startGateway, textOf, tmpDir } from './helpers.mjs';
import { fakeRoblox } from './uploads-fakes.mjs';
import { STRING, placeBytes, strings } from './place-bytes.mjs';

const PLACE = 555;
const UNIVERSE = 777;
/** The place as Roblox has it (a binary place, so the carry check reads it). */
const LIVE = placeBytes({ classes: [{ name: 'ModuleScript', count: 1 }], props: [{ cls: 0, name: 'Source', type: STRING, body: strings(['return "live"']) }] });
/** What the merge writes. */
const MERGED = placeBytes({ classes: [{ name: 'ModuleScript', count: 1 }], props: [{ cls: 0, name: 'Source', type: STRING, body: strings(['return "build"']) }] });

/** @type {Awaited<ReturnType<typeof startGateway>>} */
let g;
/** @type {ReturnType<typeof fakeRoblox>} */
let roblox;
let pushed = '';
/** @type {string[]} the Rojo store's build servers added and removed */
const builds = [];
/** @type {Map<string, number>} each build server's port, by id */
const ports = new Map();
/** @type {number[]} the ports whose tree was read */
const trees = [];
/** @type {*[]} the programs the merge ran: {program, args} or the Lune job */
const runs = [];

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

/**
 * The programs the merge runs, as each would answer: rojo build writes a place; Lune writes the merged file, the
 * download written back and the report (drift only when there is a previous build).
 * @type {import('../src/features/testCopies/placeMerge.js').Run}
 */
async function toolRun(program, args) {
  if (args[0] === 'build') {
    runs.push({ program, args });
    fs.writeFileSync(args[3], MERGED);
    return '';
  }
  const job = JSON.parse(fs.readFileSync(args[2], 'utf8'));
  runs.push({ program, job });
  assert.ok(fs.existsSync(args[1]) && args[1].endsWith('placeMerge.luau'), 'Lune runs the merge script copied next to the job');
  assert.deepEqual(fs.readFileSync(job.live), LIVE, 'the download is what Lune merges into');
  fs.writeFileSync(job.roundTrip, fs.readFileSync(job.live));
  fs.writeFileSync(job.out, MERGED);
  fs.writeFileSync(job.report, JSON.stringify({
    scripts: { added: {}, changed: ['ReplicatedStorage/Shared/Main'], removed: {} }, instances: { added: 0, removed: 0, updated: 1 },
    removed: {}, notSet: {}, skipped: {}, properties: { 'ModuleScript.Source': 1 }, problems: {},
    ...(job.prevBuild ? { drift: { changed: {}, missing: {}, checked: 1 } } : {}),
  }));
  return '';
}

before(async () => {
  roblox = fakeRoblox();
  /** @type {*} */ (roblox.routes).places = (/** @type {*} */ call) => {
    if (call.host === 'apis.roblox.com' && call.path.startsWith('/asset-delivery-api/')) {
      return new Response(JSON.stringify({ location: `https://cdn.test/place/${call.path.split('/').pop()}` }), { headers: { 'content-type': 'application/json' } });
    }
    if (call.host === 'cdn.test') return new Response(LIVE);
    if (call.host === 'apis.roblox.com' && call.path === `/universes/v1/places/${PLACE}/universe`) {
      return new Response(JSON.stringify({ universeId: UNIVERSE }), { headers: { 'content-type': 'application/json' } });
    }
    if (call.host === 'apis.roblox.com' && call.path === `/universes/v1/${UNIVERSE}/places/${PLACE}/versions`) {
      return new Response(JSON.stringify({ versionNumber: 42 }), { headers: { 'content-type': 'application/json' } });
    }
    return undefined;
  };
  g = await startGateway([mockMachine('win', { MOCK_STUDIOS: '[]' })], {
    mode: 'full',
    values: [{ rule: 'uploads.publish.placesAgentsCanPublish', value: [String(PLACE)] }],
    deps: {
      fetch: roblox.fetch,
      features: {
        testCopies: {
          gitState: async () => ({ commit: 'abc123', branch: 'main', uncommittedFiles: 0 }),
          toolRun,
          readTree: async (/** @type {number} */ port) => {
            trees.push(port);
            return { root: 'r', instances: { r: { n: 'Hollow Game', c: 'DataModel', p: [], u: true, k: [] } } };
          },
        },
      },
    },
  });
  // Watch the real store's build servers come and go (the calls go through unchanged).
  const store = /** @type {*} */ (g.gw.features.rojo).servers;
  const add = store.addBuild.bind(store);
  const remove = store.removeBuild.bind(store);
  store.addBuild = (/** @type {string} */ file) => {
    const out = add(file);
    builds.push(`add ${out.project?.id ?? out.error}`);
    if (out.project) ports.set(out.project.id, out.project.port);
    return out;
  };
  store.removeBuild = async (/** @type {string} */ id) => { builds.push(`remove ${id}`); return remove(id); };

  const added = await g.api('POST', '/rojo/projects', { projectPath: gameRepo(), start: true });
  assert.equal(added.status, 201, added.text);
  const key = await g.api('POST', '/keys', { label: 'Main', value: 'KEY-PUBLISH', uses: ['place', 'publish'] });
  assert.equal(key.status, 200, key.text);
});
after(async () => { await g?.close(); });

const json = (/** @type {*} */ r) => JSON.parse(textOf(r));
const posts = () => roblox.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/versions'));

test('publish_place dry_run through the gateway: the download, the commit built with the store\'s Rojo, its build server read for its tree, the Lune merge; nothing posted', async () => {
  const r = await g.call('publish_place', { project: 'Hollow Game', commit: pushed.slice(0, 10), build_label: 'Build 1', dry_run: true, intent: 'Dry run of Build 1' });
  const out = json(r);
  assert.equal(out.ok, true, textOf(r));
  assert.equal(out.dry_run, true);
  assert.equal(out.commit, pushed);
  assert.equal(out.place_id, PLACE);
  assert.equal(out.universe_id, UNIVERSE);
  assert.equal(out.would_publish, true);
  assert.equal(out.bytes, MERGED.length);
  assert.deepEqual(out.changes.scripts, { added: [], changed: ['ReplicatedStorage/Shared/Main'], removed: [] });
  assert.match(out.drift, /^not checked/);
  assert.equal(out.machine, undefined, 'no machine takes part');
  const [added, removed] = builds;
  assert.match(added, /^add build-/);
  const buildId = added.slice('add '.length);
  assert.equal(removed, `remove ${buildId}`, 'the build server is gone after');
  assert.deepEqual(trees, [ports.get(buildId)], 'the tree read is the build server\'s');
  const rojoRuns = runs.filter((x) => x.args);
  assert.equal(rojoRuns.length, 1);
  assert.equal(rojoRuns[0].program, 'rojo-fake', 'the build uses the Rojo store\'s own program');
  assert.equal(runs.filter((x) => x.job).length, 1);
  assert.equal(posts().length, 0, 'nothing was posted');
  assert.equal((await g.api('GET', '/devices-map')).body.testCopies.length, 0, 'no test copy was opened');
});

test('publish_place through the gateway posts the merged file with the Publish key and answers the version; the next run checks drift against it', async () => {
  runs.length = 0;
  const r = await g.call('publish_place', { project: 'Hollow Game', commit: pushed, build_label: 'Build 1', intent: 'Publish Build 1' });
  const out = json(r);
  assert.equal(out.ok, true, textOf(r));
  assert.equal(out.version, 42);
  const [post] = posts();
  assert.equal(post?.headers['x-api-key'], 'KEY-PUBLISH');
  assert.equal(post?.query, '?versionType=Published');
  // The fake records a Uint8Array body as String() of it: its bytes joined by commas.
  const sent = Buffer.from(String(post?.text).split(',').map(Number));
  assert.deepEqual(sent, MERGED, 'the merged file is what went up');
  const events = (await g.activity()).filter((e) => e.type === 'place-published');
  assert.equal(events.length, 1);
  assert.equal(events[0].commit, pushed);
  assert.match(events[0].message, /Published Hollow Game Build 1 .* to place 555 as version 42/);

  runs.length = 0;
  const again = json(await g.call('publish_place', { project: 'Hollow Game', commit: pushed, dry_run: true, intent: 'Dry run again' }));
  assert.equal(again.ok, true, again.error);
  assert.equal(again.drift.against, pushed);
  assert.equal(again.version_before, 42);
  assert.deepEqual(runs.filter((x) => x.args).map((x) => path.basename(x.args[3])).sort(), ['build.rbxl', 'previous.rbxl']);
  assert.ok(runs.find((x) => x.job)?.job.prevBuild.endsWith('previous.rbxl'));
});

test('publish_place through the gateway refuses a place off the list, before any build', async () => {
  builds.length = 0;
  runs.length = 0;
  g.gw.store.set({ by: 'test', rule: 'uploads.publish.placesAgentsCanPublish', value: [] });
  const out = json(await g.call('publish_place', { project: 'Hollow Game', commit: pushed, intent: 'Publish' }));
  assert.equal(out.ok, false);
  assert.match(out.error, /not on Places agents can publish/);
  assert.deepEqual(builds, []);
  assert.deepEqual(runs, []);
});
