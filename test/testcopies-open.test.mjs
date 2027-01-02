// open_test_copy (src/features/testCopies): save the hub's Studios first,
// download the place with the account (a fake Roblox here), name the file
// uniquely, deliver it, open it through open_place on a machine
// playtestPick.js chose, and record its purpose for the Devices map.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { createFeature as createSignIn } from '../src/features/signIn/index.js';
import { createFeature as createTestCopies } from '../src/features/testCopies/index.js';
import { bannedPlace, isOwnPlaceFile, parseProjectJson, projectPlaceId } from '../src/features/testCopies/project.js';
import { isTestCopyFile } from '../src/machines/placeHost.js';
import { NotConnected } from '../src/machines/backend.js';
import { TEST_COPIES_MACHINE_FOLDER_PURGE_DAYS, TEST_COPIES_ROJO_SYNC_TIMEOUT_SECONDS, TEST_COPIES_TOOLS_LISTED_WAIT_MS } from '../src/constants/testCopies.js';

const PLACE = 555;
const AGENT_ALLOWED = { machines: { agent: { 'machines.mode': 'both' } } };

/** A fake Roblox: asset delivery for places, by key or cookie. */
function fakeRoblox({ keyWorks = true, cookieWorks = true } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers ?? {} });
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (String(url).includes('apis.roblox.com/asset-delivery-api')) return keyWorks ? json({ location: `https://cdn.test/place/${url.split('/').pop()}` }) : json({ errors: [{ message: 'Forbidden' }] }, 403);
    if (String(url).includes('assetdelivery.roblox.com')) return cookieWorks ? json({ locations: [{ location: `https://cdn.test/place/${url.split('/').pop()}` }] }) : json({ message: 'nope' }, 401);
    if (String(url).startsWith('https://cdn.test/place/')) return new Response(Buffer.from(`<roblox place ${url.split('/').pop()} bytes>`));
    return json({}, 404);
  };
  return { fetch, calls };
}

async function setup(o = {}) {
  const w = await createFakeWorld({ values: AGENT_ALLOWED, ...o });
  w.router.mode = o.mode ?? 'full'; // these tests are about what the gateway does in full mode; observe mode: test/testcopies-observe.test.mjs
  const repo = fs.mkdtempSync(path.join(w.dataDir, 'repo-'));
  fs.writeFileSync(path.join(repo, 'default.project.jsonc'), '{\n  // the game\n  "name": "Hollow Game",\n  "servePlaceIds": [555,],\n}\n');
  const projects = {
    find: (p) => (p === 'harbor' ? { project: { id: 'harbor', name: 'Hollow Game', projectPath: path.join(repo, 'default.project.jsonc') } } : { error: `No Rojo project '${p}'.` }),
    list: () => [{ id: 'harbor', name: 'Hollow Game' }, { id: 'jb', name: 'Jungle Base' }],
  };
  const roblox = fakeRoblox(o.roblox);
  const signIn = createSignIn({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost } });
  const launch = createLaunch({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, studios: w.studios, signIn: signIn.watch, sleep: w.clock.sleep, findUniverse: async (id) => id, ...(o.playtestHolder ? { playtestHolder: o.playtestHolder } : {}), ...(o.fromRun ? { fromRun: o.fromRun } : {}) } });
  const tcDeps = { launch, signIn: signIn.watch, projects, sleep: w.clock.sleep, fetch: roblox.fetch, credentials: () => ({ apiKey: 'KEY', cookie: 'COOKIE' }), gitState: async () => ({ commit: 'abc123', branch: 'main', uncommittedFiles: 0 }), ...o.deps };
  const tc = createTestCopies({ ...w, now: w.clock.now, deps: tcDeps });
  const open = async (args, callCtx) => (await tc.tools[0].handler(args, callCtx)).structuredContent;
  const close = async (id) => (await launch.tools.find((t) => t.name === 'close_studio').handler({ target_studio_id: id })).structuredContent;
  return { ...w, launch, tc, tcDeps, open, close, roblox };
}

test('a copy is saved, downloaded, delivered to the playtest machine, opened there, and named by its purpose', async () => {
  const s = await setup();
  s.studios.add('win', { id: 'main', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  const r = await s.open({ project: 'harbor' }, { intent: 'Verify the edge cleanup fix' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.machine, 'agent');
  assert.deepEqual(s.studios.saved, ['win:main'], 'the hub Studio of that place was saved first');
  assert.equal(r.hub_save.status, 'saved');
  assert.deepEqual(r.hub_save.windows.map((w) => [w.target_studio_id, w.status]), [['win:main', 'Saved']]);
  assert.equal(r.snapshot.place_id, PLACE);
  assert.equal(r.snapshot.downloaded, true);
  assert.equal(r.snapshot.via, 'Open Cloud key');
  assert.equal(s.roblox.calls[0].headers['x-api-key'], 'KEY');
  assert.match(r.file, /^\/Users\/tester\/\.rag\/places\/hollow-game-\d{8}-\d{6}\.v3\.rbxl$/);
  assert.ok(isTestCopyFile(r.file));
  assert.ok(s.hosts.get('agent').files.has(r.file), 'delivered to the machine');
  assert.equal(r.opened.status, 'connected');
  assert.match(r.opened.target_studio_id, /^agent:/);
  assert.equal(s.hosts.get('agent').launches[0].spec.file, r.file);
  assert.equal(r.purpose, 'Verify the edge cleanup fix');
  assert.deepEqual(r.repo, { commit: 'abc123', branch: 'main', uncommittedFiles: 0 });
  assert.match(r.next, new RegExp(`playtest in ${r.opened.target_studio_id}`));
  const [listed] = s.tc.copies.list();
  assert.equal(listed.purpose, 'Verify the edge cleanup fix');
  assert.equal(listed.state, 'open');
  assert.equal(listed.target, r.opened.target_studio_id);
  assert.equal(listed.machine, 'agent');
  assert.equal(listed.placeId, String(PLACE));
  assert.equal(s.tc.copies.byTarget(r.opened.target_studio_id).purpose, 'Verify the edge cleanup fix');
  assert.equal(s.tc.copies.testCopyOf(r.opened.target_studio_id).purpose, 'Verify the edge cleanup fix');
});

test('harness: true writes the PlayTest harness into the opened copy (scripted injectHarness); a failure is a warning, the copy stays open', async () => {
  const asked = [];
  let answer = { ok: true, units: 2, suites: ['Round'], note: 'from disk' };
  const s = await setup({ deps: { injectHarness: async (project, target) => { asked.push({ project, target }); return answer; } } });
  const r = await s.open({ project: 'harbor', harness: true });
  assert.deepEqual(asked, [{ project: 'harbor', target: r.opened.target_studio_id }]);
  assert.deepEqual(r.harness, answer);
  assert.ok(!r.warning);
  answer = { ok: false, error: 'Hollow Game has no PlayTest harness' };
  const bad = await s.open({ project: 'harbor', harness: true });
  assert.equal(bad.opened.status, 'connected');
  assert.match(bad.warning, /The PlayTest harness was not written in: Hollow Game has no PlayTest harness/);
  const plain = await s.open({ project: 'harbor' });
  assert.equal(plain.harness, undefined, 'off by default');
  assert.equal(asked.length, 2);
});

test('purpose: an explicit purpose wins over the intent; none gives null; it survives a restart', async () => {
  const s = await setup();
  const a = await s.open({ project: 'harbor', purpose: '  Edge   cleanup verify ' }, { intent: 'something else' });
  assert.equal(a.purpose, 'Edge cleanup verify');
  s.clock.advance(1000);
  const b = await s.open({ project: 'harbor' });
  assert.equal(b.purpose, null);
  const again = createTestCopies({ ...s, now: s.clock.now, deps: { launch: s.launch, projects: { find: () => ({ error: 'x' }) } } });
  assert.deepEqual(again.copies.list().map((c) => c.purpose), ['Edge cleanup verify', null]);
});

test('copies made in the same second get distinct files, and each one downloads the place again (never a download from moments ago)', async () => {
  let downloads = 0;
  const roblox = fakeRoblox();
  const fetch = async (/** @type {*} */ url, /** @type {*} */ init) => { if (String(url).startsWith('https://cdn.test/place/')) downloads += 1; return roblox.fetch(url, init); };
  const s = await setup({ deps: { fetch } });
  const a = await s.open({ project: 'harbor', open: false });
  const b = await s.open({ project: 'harbor', open: false });
  assert.notEqual(a.file, b.file);
  assert.match(b.file, /hollow-game-2-\d{8}-\d{6}\.v3\.rbxl$/);
  assert.equal(b.snapshot.downloaded, true);
  assert.equal(downloads, 2, 'the second copy fetched the place again, one second later');
  assert.match(b.next, /Open it with open_place/);
});

test('a copy built with open: false is never listed or counted as a test copy until open_place opens its file', async () => {
  const s = await setup();
  const built = await s.open({ project: 'harbor', purpose: 'JB download check', open: false });
  assert.equal(built.ok, true);
  assert.deepEqual(s.tc.copies.list(), [], 'not on the map');
  assert.equal(s.tc.copies.list({ built: true }).length, 1, 'still known, so open_place on its file keeps its purpose');
  assert.equal(s.tc.copies.openCount(built.machine), 0, 'the machine card counts no copy');
  // Opened later with open_place on its file: it is a test copy like the rest.
  const opened = await s.launch.launcher.open({ machine: built.machine, file: built.file }, { testCopy: true });
  assert.equal(opened.status, 'connected', JSON.stringify(opened));
  assert.deepEqual(s.tc.copies.list().map((c) => [c.purpose, c.state]), [['JB download check', 'open']]);
  assert.equal(s.tc.copies.openCount(built.machine), 1);
  // Another one never opened stays known (off the list) while its file may still be on the machine.
  const left = await s.open({ project: 'harbor', purpose: 'left built', open: false });
  assert.equal(s.tc.copies.list({ built: true }).some((c) => c.file === left.file), true);
  assert.deepEqual(s.tc.copies.list().map((c) => c.purpose), ['JB download check']);
});

test('the hub Studio is always saved first (TEST_COPIES_SAVE_HUB_STUDIOS_FIRST), and a failed save warns', async () => {
  const s = await setup();
  s.studios.add('win', { id: 'main', name: 'Hollow Game (placeId: 555)', placeId: PLACE, saveStatus: 'Failed' });
  const w = await s.open({ project: 'harbor', open: false });
  assert.match(w.warning, /could not be saved first.*fixed in code: testCopies\.TEST_COPIES_SAVE_HUB_STUDIOS_FIRST/);
});

test("a copy whose project's Rojo sync is down says it may have old code (TEST_COPIES_WARN_STALE_CODE); one synced says nothing", async () => {
  const asked = [];
  let answer = "Jungle Base's Rojo sync into Jungle Base has been down since 12:00:00Z, so this copy may have old code.";
  const s = await setup({ deps: { syncCheck: async (project, windows) => { asked.push({ project, windows }); return answer; } } });
  s.studios.add('win', { id: 'main', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  const down = await s.open({ project: 'harbor', open: false });
  assert.deepEqual(asked, [{ project: 'harbor', windows: ['win:main'] }], 'asked about the hub Studios just saved');
  assert.match(down.warning, /has been down since 12:00:00Z, so this copy may have old code\./);
  assert.ok(s.activity.list().some((e) => e.constant === 'testCopies.TEST_COPIES_WARN_STALE_CODE'));
  assert.equal(down.stale_source, true, 'a flag an agent can check, not only words');
  // TEST_COPIES_STALE_SOURCE_TEXT: which saved place it is, by when these bytes were first downloaded.
  assert.match(down.warning, new RegExp(`It is built from place ${PLACE} as last saved on Roblox: every download since \\d\\d:\\d\\d:\\d\\dZ has been this same file\\.`));
  const again = await s.open({ project: 'harbor', open: false });
  const since = (/** @type {string} */ text) => /since (\d\d:\d\d:\d\dZ) has been/.exec(text)?.[1];
  assert.equal(since(again.warning), since(down.warning), 'the same bytes downloaded again keep their first time');
  answer = null;
  const fine = await s.open({ project: 'harbor', open: false });
  assert.ok(!fine.warning, 'a synced project: no warning');
  assert.equal(fine.stale_source, undefined);
});

test('TEST_COPIES_ROJO_SYNC: each opened copy gets one Rojo sync before the answer; done, the stale warning goes; failed, the answer says why and keeps stale_source', async () => {
  /** @type {*[]} */
  const asked = [];
  /** @type {*} */
  let answer = { ok: true, link: 'sshTunnel', seconds: 4 };
  const stale = "Jungle Base's Rojo sync into Jungle Base is waiting for Play to end there, so this copy may have old code.";
  const s = await setup({ deps: { syncCheck: async () => stale, copySync: async (...a) => { asked.push(a); return answer; } } });
  s.studios.add('win', { id: 'main', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  const synced = await s.open({ project: 'harbor' });
  assert.equal(synced.ok, true, JSON.stringify(synced));
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0], ['harbor', synced.opened.target_studio_id, PLACE, TEST_COPIES_ROJO_SYNC_TIMEOUT_SECONDS], 'the copy, its source place, after it opened');
  assert.deepEqual(synced.rojo_sync, { synced: true, link: 'sshTunnel', seconds: 4 });
  assert.equal(synced.warning, undefined, 'its code is the files now: no stale warning');
  assert.equal(synced.stale_source, undefined);
  assert.match(synced.code, /^the project's files as Rojo served them at \d\d:\d\d:\d\dZ \(abc123\), synced once/);
  await s.close(synced.opened.target_studio_id);

  answer = { ok: false, error: 'Timed out connecting to \'Hollow Game\'' };
  const failed = await s.open({ project: 'harbor' });
  assert.deepEqual(failed.rojo_sync, { synced: false, error: 'Timed out connecting to \'Hollow Game\'' });
  assert.match(failed.warning, /^Its one-time Rojo sync of Hollow Game did not finish \(Timed out connecting to 'Hollow Game'\), so its code is what was last saved on Roblox/);
  assert.match(failed.warning, /waiting for Play to end there/, 'the stale warning stays after it');
  assert.equal(failed.stale_source, true);
  await s.close(failed.opened.target_studio_id);

  // A project not served: skipped quietly; open: false (no window) asks nothing.
  answer = { ok: false, skipped: true, error: "Hollow Game's Rojo server is stopped" };
  const skipped = await s.open({ project: 'harbor' });
  assert.deepEqual(skipped.rojo_sync, { synced: false, skipped: "Hollow Game's Rojo server is stopped" });
  assert.doesNotMatch(skipped.warning, /one-time Rojo sync/);
  answer = { ok: false, skipped: true, nothing: true, error: "Hollow Game's project file maps no files" };
  const none = await s.open({ project: 'harbor' });
  assert.deepEqual(none.rojo_sync, { synced: false, skipped: "Hollow Game's project file maps no files", nothing_to_sync: true });
  await s.close(none.opened.target_studio_id);
  await s.close(skipped.opened.target_studio_id);
  const before = asked.length;
  await s.open({ project: 'harbor', open: false });
  assert.equal(asked.length, before);
});

test("codeFrom: a run's frozen code is synced into the copy instead of the project's live one, once it is served, whatever the live sync does", async () => {
  /** @type {*[]} */
  const said = [];
  const s = await setup({ deps: { syncCheck: async () => { said.push('live sync read'); return 'may be old'; }, copySync: async (/** @type {*[]} */ ...a) => { said.push(a[0]); return { ok: true, method: 'once' }; } } });
  s.studios.add('win', { id: 'main', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  const run = async (/** @type {() => Promise<*>} */ ready) => (await s.tc.copies.open({ project: 'harbor', purpose: 'x' }, { codeFrom: { id: 'run_1', ready } }));
  const made = await run(async () => { said.push('served'); });
  assert.deepEqual(said, ['served', 'run_1']);
  assert.deepEqual(made.rojo_sync, { synced: true, method: 'once' });
  assert.match(made.code, /^the run's frozen code, synced once/);
  assert.equal(made.warning, undefined);
  await s.close(made.opened.target_studio_id);

  // Its server did not come up: the copy says so; the live project is never synced in its place.
  said.length = 0;
  const failed = await run(async () => { throw new Error('the server ended'); });
  assert.deepEqual([said, failed.rojo_sync], [[], { synced: false, error: 'the server ended' }]);
  await s.close(failed.opened.target_studio_id);
});

test("runPlace: a run's place file is opened as the project's test copy, synced as the id its code is served for, saves no Studio and is kept on the machine", async () => {
  /** @type {*[]} */
  const synced = [];
  const s = await setup({ deps: { copySync: async (/** @type {*[]} */ ...a) => { synced.push(a.slice(0, 3)); return { ok: true, method: 'once' }; } } });
  s.studios.add('win', { id: 'main', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  // A name that says nothing of the project: the run said whose it is.
  const file = path.join(s.dataDir, 'Obby Reference Map.rbxl');
  fs.writeFileSync(file, 'core place');
  const runPlace = { file, from: 'C:\\places\\Obby Reference Map.rbxl', syncAs: 987654 };
  const made = await s.tc.copies.open({ project: 'harbor', purpose: 'x' }, { codeFrom: { id: 'run_1', ready: async () => {} }, runPlace });
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.deepEqual(synced, [['run_1', made.opened.target_studio_id, 987654]]);
  assert.deepEqual([made.kind, made.project.name, made.snapshot.file, made.hub_save], [undefined, 'Hollow Game', runPlace.from, undefined]);
  assert.match(made.file, /hollow-game-\d{8}-\d{6}\.v3\.rbxl$/);
  assert.deepEqual(s.studios.saved, []);
  assert.equal(s.roblox.calls.length, 0, 'nothing downloaded');
  const host = s.hosts.get('agent');
  assert.deepEqual([...host.kept.keys()], [createHash('sha256').update('core place').digest('hex')]);
  await s.close(made.opened.target_studio_id);

  // A published place is not kept: every save of it is another file.
  host.kept.clear();
  const published = await s.open({ project: 'harbor' });
  assert.equal(host.kept.size, 0);
  await s.close(published.opened.target_studio_id);

  // The user's list holds for the file's name too.
  s.rules.useValues({ ...AGENT_ALLOWED, global: { 'playtests.placesAgentsCantPlaytest': ['777'] } });
  const listed = await s.tc.copies.open({ project: 'harbor', purpose: 'x' }, { runPlace: { ...runPlace, from: 'C:\\places\\777.rbxl' } });
  assert.match(listed.error, /777/);
});

test('ref: open_test_copy and sync_test_copy put the code at a commit in the copy and name it, harness included, and let go of it after; a ref that is not there opens nothing', async () => {
  /** @type {*[]} */
  const said = [];
  const code = { source: 'ref', what: 'feat/x at abc1234, merged with main at def5678', ref: 'feat/x', ref_commit: 'abc1234' };
  const codeAt = async (/** @type {string} */ project, /** @type {*} */ at) => {
    said.push(['code', project, at]);
    if (at.ref === 'gone') throw Object.assign(new Error("game's remote has no gone"), { fault: 'yours' });
    return { id: 'copy_1', code, repoDir: 'frozen', ready: async () => { said.push('ready'); if (at.ref === 'broken') throw new Error('Rojo could not serve it'); }, close: async () => { said.push('closed'); } };
  };
  const s = await setup({ deps: {
    codeAt, gitState: async () => ({ commit: 'hub', branch: 'main', uncommittedFiles: 2 }), injectHarness: async (/** @type {*[]} */ ...a) => { said.push(['harness', a[0], a[2]]); return { ok: true }; },
    copySync: async (/** @type {*[]} */ ...a) => { said.push(['sync', a[0]]); return { ok: true, method: 'once' }; },
  } });
  const made = await s.open({ project: 'harbor', ref: 'feat/x', linked_refs: { '../framework': 'feat/y' }, harness: true });
  assert.deepEqual(said, [['code', 'harbor', { ref: 'feat/x', linkedRefs: { '../framework': 'feat/y' } }], 'ready', ['sync', 'copy_1'], ['harness', 'harbor', 'frozen'], 'closed']);
  assert.match(made.code, /^feat\/x at abc1234, merged with main at def5678, synced once/);
  assert.deepEqual([made.code_at, made.repo], [code, undefined], "the hub's own commit is not what is in it");

  const sync = async (/** @type {*} */ args) => (await s.tc.tools.find((/** @type {*} */ t) => t.name === 'sync_test_copy').handler({ target_studio_id: made.opened.target_studio_id, ...args })).structuredContent;
  said.length = 0;
  const again = await sync({ ref: 'feat/x' });
  assert.deepEqual([again.ok, again.code, again.code_at, again.commit], [true, code.what, code, undefined]);
  assert.deepEqual(said, [['code', 'harbor', { ref: 'feat/x', linkedRefs: {} }], 'ready', ['sync', 'copy_1'], 'closed']);
  said.length = 0;
  const broken = await sync({ ref: 'broken' });
  assert.deepEqual([broken.ok, broken.error, said.slice(1)], [false, 'Rojo could not serve it', ['ready', 'closed']]);
  assert.deepEqual([(await sync({ ref: 'gone' })).error, (await sync({ linked_refs: { a: 'b' } })).ok], ["game's remote has no gone", false]);
  await s.close(made.opened.target_studio_id);

  said.length = 0;
  const gone = await s.open({ project: 'harbor', ref: 'gone' });
  assert.deepEqual([gone.ok, gone.stage, gone.fault, gone.error, gone.opened], [false, 'code', 'yours', "game's remote has no gone", undefined]);
  for (const args of [{ open: false }, { place_file: 'C:/x.rbxl' }]) assert.match((await s.open({ project: 'harbor', ref: 'feat/x', ...args })).error, /leave out place_file and open/);
  assert.equal(said.length, 1, 'nothing else was read');
});

test("sync_test_copy (the user 2026-12-11): syncs only a gateway test copy, of its own project and place, and answers the commit, uncommitted files and seconds; any other Studio is refused with nothing asked", async () => {
  /** @type {*[]} */
  const asked = [];
  const answer = { ok: true, method: 'once', link: 'appTunnel', seconds: 3, changes: { added: 1, updated: 4, removed: 2, unapplied: 0 } };
  const harbor = { id: 'harbor', name: 'Hollow Game', projectPath: path.join('repo', 'default.project.jsonc') };
  const projects = {
    find: (/** @type {string} */ p) => (p === 'harbor' || p === 'Hollow Game' ? { project: harbor } : { error: `No Rojo project '${p}'.` }),
    list: () => [{ id: 'harbor', name: 'Hollow Game' }],
  };
  const s = await setup({ deps: { projects, copySync: async (/** @type {*[]} */ ...a) => { asked.push(a); return answer; }, gitState: async () => ({ commit: 'def456', branch: 'main', uncommittedFiles: 2 }) } });
  const tool = s.tc.tools.find((t) => t.name === 'sync_test_copy');
  assert.match(tool.description, /^Only for your own test copy/);
  assert.match(tool.description, /refuses every other Studio, the user's own included/);
  const sync = async (/** @type {string} */ id) => (await tool.handler({ target_studio_id: id })).structuredContent;
  // The user's own Studio with the project's place open.
  s.studios.add('win', { id: 'main', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  const copy = await s.open({ project: 'harbor', place_id: PLACE });
  assert.equal(copy.ok, true, JSON.stringify(copy));
  assert.equal(asked.length, 1, 'its first sync as it opened');
  assert.deepEqual(copy.rojo_sync, { synced: true, method: 'once', link: 'appTunnel', seconds: 3, changes: answer.changes });

  const out = await sync(copy.opened.target_studio_id);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(asked[1], ['harbor', copy.opened.target_studio_id, PLACE, TEST_COPIES_ROJO_SYNC_TIMEOUT_SECONDS], 'its own project and source place');
  assert.deepEqual({ project: out.project, commit: out.commit, uncommitted: out.uncommitted_files, sync: out.rojo_sync },
    { project: 'Hollow Game', commit: 'def456', uncommitted: 2, sync: { synced: true, method: 'once', link: 'appTunnel', seconds: 3, changes: answer.changes } });
  assert.equal(typeof out.seconds, 'number');

  // Not a test copy: refused before anything is asked, the user's own Studio included, and a window nobody knows.
  for (const id of ['win:main', 'win:nobody', '']) {
    const no = await sync(id);
    assert.equal(no.ok, false);
    assert.match(no.error, /is not a gateway test copy: sync_test_copy only syncs test copies opened by open_test_copy or run_playtest/);
  }
  assert.equal(asked.length, 2, 'nothing asked for a window that is not a copy');
  await s.close(copy.opened.target_studio_id);
  assert.equal((await sync(copy.opened.target_studio_id)).ok, false, 'a closed copy is no copy');
  assert.equal(asked.length, 2);
  // For an agent on another PC, both answers say that it is the hub's folder.
  const files = { device: 'den_pc' };
  const opened = await s.open({ project: 'harbor', place_id: PLACE }, { files });
  const there = (await tool.handler({ target_studio_id: opened.opened.target_studio_id }, { files })).structuredContent;
  assert.deepEqual([out.code_on, copy.code_on, there.code_on, opened.code_on], [undefined, undefined, 'win', 'win']);
  assert.ok(there.code_folder && there.code_folder === opened.code_folder && !('code_folder' in copy), 'and which folder');
});

/** Two checkouts of one game and a project whose files are on another machine. @param {string[]} [gone] ids no longer there */
function manyProjects(gone = []) {
  const dir = path.join('repo', 'a');
  const all = [
    { id: 'main-checkout', name: 'Hollow Game', projectPath: path.join(dir, 'default.project.json'), host: null, placeIds: [PLACE] },
    { id: 'fix-checkout', name: 'Hollow Game', projectPath: path.join('repo', 'b', 'default.project.json'), host: null, placeIds: [PLACE] },
    { id: 'jb', name: 'Jungle Base', projectPath: '/Users/tester/jungle/default.project.json', host: 'agent', placeIds: [777] },
  ];
  const live = () => all.filter((p) => !gone.includes(p.id));
  return {
    list: () => live().map(({ projectPath, ...p }) => p),
    find: (/** @type {string} */ q) => {
      const byId = live().find((p) => p.id === q);
      const named = byId ? [byId] : live().filter((p) => p.name === q);
      return named.length === 1 ? { project: named[0] } : { error: named.length ? `'${q}' matches more than one project` : `No Rojo project '${q}'.` };
    },
  };
}

test('sync_test_copy syncs the project the copy was made from, by its id: a second checkout with the same name changes nothing, also after a restart; a removed project says so', async () => {
  /** @type {*[]} */
  const asked = [];
  /** @type {string[]} */
  const gone = [];
  const deps = { projects: manyProjects(gone), copySync: async (/** @type {*[]} */ ...a) => { asked.push(a[0]); return { ok: true, method: 'once' }; } };
  const s = await setup({ deps });
  const r = await s.open({ project: 'fix-checkout' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const id = r.opened.target_studio_id;
  assert.equal((await s.tc.copies.syncCopy({ target_studio_id: id })).ok, true);
  // The record on disk carries the id, so a gateway started later knows it too.
  const again = createTestCopies({ ...s, now: s.clock.now, deps: { launch: s.launch, ...deps } });
  assert.equal((await again.copies.syncCopy({ target_studio_id: id })).ok, true);
  assert.deepEqual(asked, ['fix-checkout', 'fix-checkout', 'fix-checkout']);
  gone.push('fix-checkout');
  const none = await s.tc.copies.syncCopy({ target_studio_id: id });
  assert.equal(none.ok, false);
  assert.match(none.error, /project \(Hollow Game, id fix-checkout\) is not a Rojo project on this gateway any more/);
  assert.equal(asked.length, 3, 'never the other checkout of that name');
});

test('a copy recorded before ids were kept: its project name is used only while exactly one project has it', async () => {
  /** @type {string[]} */
  const gone = [];
  /** @type {*[]} */
  const asked = [];
  const deps = { projects: manyProjects(gone), copySync: async (/** @type {*[]} */ ...a) => { asked.push(a[0]); return { ok: true, method: 'once' }; } };
  const s = await setup({ deps });
  const id = (await s.open({ project: 'fix-checkout' })).opened.target_studio_id;
  const file = path.join(s.dataDir, 'test-copies.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const c of saved.copies) delete c.projectId;
  fs.writeFileSync(file, JSON.stringify(saved));
  asked.length = 0;
  const old = createTestCopies({ ...s, now: s.clock.now, deps: { launch: s.launch, ...deps } });
  const two = await old.copies.syncCopy({ target_studio_id: id });
  assert.equal(two.ok, false);
  assert.match(two.error, /2 Rojo projects have that name \(main-checkout, fix-checkout\)/);
  gone.push('main-checkout');
  assert.equal((await old.copies.syncCopy({ target_studio_id: id })).ok, true);
  assert.deepEqual(asked, ['fix-checkout']);
});

test("a project whose files are on another machine: its place comes from the Rojo feature and nothing is read at its path on the hub", async () => {
  /** @type {string[]} */
  const git = [];
  const s = await setup({ deps: { projects: manyProjects(), gitState: async (/** @type {string} */ folder) => { git.push(folder); return { commit: 'abc123', branch: 'main', uncommittedFiles: 0 }; }, copySync: async () => ({ ok: true, method: 'once' }) } });
  const r = await s.open({ project: 'jb' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.snapshot.place_id, 777);
  assert.equal(r.repo, undefined, "the hub's disk holds no repo of it");
  const synced = await s.tc.copies.syncCopy({ target_studio_id: r.opened.target_studio_id });
  assert.deepEqual([synced.ok, synced.commit], [true, null]);
  assert.deepEqual(git, []);
  // The same path on the hub names another place: still the project's own machine's list.
  const file = path.join(s.dataDir, 'default.project.json');
  fs.writeFileSync(file, JSON.stringify({ name: 'Other', servePlaceIds: [1] }));
  assert.equal(projectPlaceId({ projectPath: file, host: 'agent', placeIds: null }), null);
  assert.equal(projectPlaceId({ projectPath: file, host: null }), 1);
  assert.equal(isOwnPlaceFile({ name: 'Jungle Base', projectPath: file, host: 'agent' }, path.join(s.dataDir, 'Pyramid Build.rbxl'), [777]), false);
});

test('P22: only hub Studios the status reports idle or busy are saved first (TEST_COPIES_SAVE_ONLY_STATUSES); one not seen yet counts as idle', async () => {
  const statuses = { 'win:idle': 'idle', 'win:busy': 'busy', 'win:sick': 'unresponsive', 'win:jail': 'quarantined', 'win:new': 'gone' };
  const s = await setup({ deps: { studioStatus: (id) => statuses[id] } });
  for (const id of Object.keys(statuses)) s.studios.add('win', { id: id.slice(4), name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  const r = await s.open({ project: 'harbor', open: false });
  assert.deepEqual([...s.studios.saved].sort(), ['win:busy', 'win:idle', 'win:new']);
  assert.deepEqual(r.hub_save.windows.map((x) => x.target_studio_id).sort(), ['win:busy', 'win:idle', 'win:new']);
});

test('the download falls back to the cookie when the key is refused (ACCOUNTS_COOKIE_ALLOWED)', async () => {
  const s = await setup({ roblox: { keyWorks: false } });
  const r = await s.open({ project: 'harbor', open: false });
  assert.equal(r.snapshot.via, 'cookie');
});

/** A fake Roblox whose account behind the key BANNED is moderated; every other key downloads. */
function moderatedRoblox() {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const key = init.headers?.['x-api-key'] ?? '';
    calls.push({ url: String(url), key });
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (String(url).includes('apis.roblox.com/asset-delivery-api')) return key === 'BANNED' ? json({ errors: [{ message: 'User is moderated' }] }, 403) : json({ location: `https://cdn.test/place/${url.split('/').pop()}` });
    if (String(url).startsWith('https://cdn.test/place/')) return new Response(Buffer.from(`<roblox place ${url.split('/').pop()} bytes>`));
    return json({}, 404);
  };
  return { fetch, calls };
}

test('TEST_COPIES_DOWNLOAD_FALLBACK_KEYS: a place key Roblox refuses as moderated is held, and the download is made with another key, download only', async () => {
  const roblox = moderatedRoblox();
  const noted = [];
  let held = '';
  const credentials = () => ({
    apiKey: held ? '' : 'BANNED', keyId: 'k-prompts', label: 'mainaccount', held,
    fallbacks: async () => [{ keyId: 'k-bands', label: 'altaccount', apiKey: 'BANDS' }],
    noteError: (keyId, error) => { noted.push(keyId); if (/user is moderated/i.test(error)) { held = 'held'; return true; } return false; },
  });
  const s = await setup({ deps: { fetch: roblox.fetch, credentials } });
  const r = await s.open({ project: 'harbor', open: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.snapshot.via, 'Open Cloud key altaccount (download only)');
  assert.deepEqual(noted, ['k-prompts'], 'the moderated key was held');
  // Next time the held key is not tried at all.
  roblox.calls.length = 0;
  const again = await s.open({ project: 'harbor', open: false });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.deepEqual(roblox.calls.filter((c) => c.url.includes('asset-delivery-api')).map((c) => c.key), ['BANDS']);
});

test('a held place key with no other key that can read the place fails at once with "the download account is moderated", once', async () => {
  const roblox = moderatedRoblox();
  const credentials = () => ({ apiKey: '', keyId: 'k-prompts', label: 'mainaccount', held: 'held', fallbacks: async () => [], noteError: () => false });
  const s = await setup({ deps: { fetch: roblox.fetch, credentials } });
  const r = await s.open({ project: 'harbor', open: false });
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'build');
  assert.match(r.error, /^Could not download place 555: the download account is moderated \(Roblox refuses the key 'mainaccount' with 'User is moderated'\)\. Do not retry/);
  assert.equal(roblox.calls.length, 0, 'nothing was sent to Roblox');
});

test('a Place downloads key held by hand, with no other key that can read the place, says it is on hold in Keys (not moderated), once', async () => {
  const roblox = moderatedRoblox();
  const credentials = () => ({ apiKey: '', keyId: 'k-bands', label: 'altaccount', held: 'held', heldBy: 'manual', fallbacks: async () => [], noteError: () => false });
  const s = await setup({ deps: { fetch: roblox.fetch, credentials } });
  const r = await s.open({ project: 'harbor', open: false });
  assert.equal(r.ok, false);
  assert.match(r.error, /^Could not download place 555: the Place downloads key 'altaccount' is on hold in Keys\. Do not retry/);
  assert.equal(roblox.calls.length, 0, 'nothing was sent to Roblox');
});

test('a place key refused as moderated whose fallback cannot read the place either says so, with each route\'s error', async () => {
  const roblox = moderatedRoblox();
  const credentials = () => ({ apiKey: 'BANNED', keyId: 'k-prompts', label: 'mainaccount', fallbacks: async () => [{ keyId: 'k-x', label: 'other', apiKey: 'BANNED' }], noteError: (_k, e) => /moderated/i.test(e) });
  const s = await setup({ deps: { fetch: roblox.fetch, credentials } });
  const r = await s.open({ project: 'harbor', open: false });
  assert.equal(r.ok, false);
  assert.match(r.error, /the download account is moderated .*\(Open Cloud key: HTTP 403: User is moderated; Open Cloud key other \(download only\): HTTP 403: User is moderated\)\. Do not retry/);
});

test('TEST_COPIES_DOWNLOAD_FALLBACK_KEYS: an empty Place downloads slot, or a key Roblox refuses for any reason, falls back to the keys that can read places', async () => {
  const roblox = moderatedRoblox();
  const fallbacks = async () => [{ keyId: 'k-bands', label: 'altaccount', apiKey: 'BANDS' }];
  // No key in the slot (Alex moving keys): not "neither a key nor a cookie".
  const empty = await setup({ deps: { fetch: roblox.fetch, credentials: () => ({ apiKey: '', fallbacks, noteError: () => false }) } });
  const r = await empty.open({ project: 'harbor', open: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.snapshot.via, 'Open Cloud key altaccount (download only)');
  // A key Roblox refuses (here: no access), not moderated: the fallback too, and nothing is held.
  const noted = [];
  const refusing = async (url, init = {}) => (init.headers?.['x-api-key'] === 'NOACCESS'
    ? new Response(JSON.stringify({ errors: [{ message: 'Forbidden' }] }), { status: 403, headers: { 'content-type': 'application/json' } })
    : roblox.fetch(url, init));
  const refused = await setup({ deps: { fetch: refusing, credentials: () => ({ apiKey: 'NOACCESS', keyId: 'k-x', label: 'x', fallbacks, noteError: (k) => { noted.push(k); return false; } }) } });
  const r2 = await refused.open({ project: 'harbor', open: false });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(r2.snapshot.via, 'Open Cloud key altaccount (download only)');
  assert.deepEqual(noted, ['k-x'], 'asked whether it was moderated; it was not');
});

test('TEST_COPIES_DOWNLOAD_FALLBACK_KEYS, any reason (2026-12-06): an empty Place downloads slot with no cookie still downloads with a key that can read the place', async () => {
  const roblox = moderatedRoblox();
  const credentials = () => ({ apiKey: '', cookie: '', keyId: '', label: '', held: '', fallbacks: async () => [{ keyId: 'k-bands', label: 'altaccount', apiKey: 'BANDS' }], noteError: () => false });
  const s = await setup({ deps: { fetch: roblox.fetch, credentials } });
  const r = await s.open({ project: 'harbor', open: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.snapshot.via, 'Open Cloud key altaccount (download only)');
});

test('TEST_COPIES_DOWNLOAD_FALLBACK_KEYS, any reason: a slot key Roblox refuses (not moderated) falls back too; with nothing anywhere the error says what is missing', async () => {
  const roblox = moderatedRoblox();
  const refusing = async (url, init = {}) => (init.headers?.['x-api-key'] === 'NOPE' ? new Response(JSON.stringify({ errors: [{ message: 'Forbidden' }] }), { status: 403 }) : roblox.fetch(url, init));
  const credentials = () => ({ apiKey: 'NOPE', keyId: 'k-1', label: 'one', fallbacks: async () => [{ keyId: 'k-1', label: 'one', apiKey: 'NOPE' }, { keyId: 'k-2', label: 'two', apiKey: 'GOOD' }], noteError: () => false });
  const s = await setup({ deps: { fetch: refusing, credentials } });
  const r = await s.open({ project: 'harbor', open: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.snapshot.via, 'Open Cloud key two (download only)', 'the slot key is never retried as its own fallback');

  const none = await setup({ deps: { fetch: roblox.fetch, credentials: () => ({ fallbacks: async () => [] }) } });
  const n = await none.open({ project: 'harbor', open: false });
  assert.equal(n.ok, false);
  assert.match(n.error, /no key in the Place downloads slot, no cookie, and no other key with legacy-asset:manage/);
});

test('a place file on the hub is copied without downloading; the place comes from the project or place_id', async () => {
  const s = await setup();
  const src = path.join(s.dataDir, 'Saved.rbxlx');
  fs.writeFileSync(src, '<roblox xml place>');
  const r = await s.open({ project: 'harbor', place_file: src, open: false });
  assert.equal(r.ok, true);
  assert.equal(r.snapshot.file, src);
  assert.match(r.snapshot.sha256, /^[0-9a-f]{64}$/, 'what the copy was made from, for run_playtest warm copies');
  assert.match(r.file, /\.rbxlx$/, 'an XML place keeps its extension');
  assert.equal(s.roblox.calls.length, 0);
  assert.match((await s.open({ project: 'harbor', place_file: 'C:\\nope\\x.rbxl' })).error, /There is no file at/);
  assert.match((await s.open({ project: 'harbor', place_file: src.replace('.rbxlx', '.txt') })).error, /must be a \.rbxl or \.rbxlx file/);
  assert.match((await s.open({ project: 'nope' })).error, /No Rojo project 'nope'/);
  const id = await s.open({ project: 'harbor', place_id: 555, open: false });
  assert.equal(id.snapshot.place_id, 555);
  // TEST_COPIES_ONLY_PROJECT_PLACES: another game's place is never copied under this project's name, and nothing downloads.
  const before = s.roblox.calls.length;
  const other = await s.open({ project: 'harbor', place_id: 777, open: false });
  assert.equal(other.ok, false);
  assert.match(other.error, /^Place 777 is not Hollow Game's: its project serves only place 555\..*\(fixed in code: testCopies\.TEST_COPIES_ONLY_PROJECT_PLACES\)$/);
  assert.equal(s.roblox.calls.length, before);
  // TEST_COPIES_PLACE_FILE_MATCHES_PROJECT: a file named for another place or project is refused; one that says nothing, or names this one, is not.
  const fileNamed = (name) => { const f = path.join(s.dataDir, name); fs.writeFileSync(f, '<roblox xml place>'); return f; };
  const byId = await s.open({ project: 'harbor', place_file: fileNamed('777.rbxl'), open: false });
  assert.match(byId.error, /^777\.rbxl looks like place 777, not Hollow Game\..*\(fixed in code: testCopies\.TEST_COPIES_PLACE_FILE_MATCHES_PROJECT\)$/);
  assert.match((await s.open({ project: 'harbor', place_file: fileNamed('Download placeId 777.rbxl'), open: false })).error, /looks like place 777/);
  const byName = await s.open({ project: 'harbor', place_file: fileNamed('Jungle_Base backup.rbxlx'), open: false });
  assert.match(byName.error, /^Jungle_Base backup\.rbxlx looks like Jungle Base, not Hollow Game\. Copy Hollow Game from its own place/);
  for (const ok of ['555.rbxl', 'HollowGame Jungle Base test.rbxl', 'Saved 20261205.rbxl']) {
    assert.equal((await s.open({ project: 'harbor', place_file: fileNamed(ok), open: false })).ok, true, ok);
  }
  assert.equal(s.roblox.calls.length, before, 'a place file never downloads');
  assert.deepEqual(parseProjectJson('{"a": "// not a comment", /* c */ "b": [1,],}'), { a: '// not a comment', b: [1] });
});

test("TEST_COPIES_REFERENCE_COPIES: a place_file that isn't the project's own is a reference copy, named after its file, outside the test-copy count", async () => {
  const s = await setup();
  const fileNamed = (name) => { const f = path.join(s.dataDir, name); fs.writeFileSync(f, '<roblox place bytes>'); return f; };
  const ref = await s.open({ project: 'harbor', place_file: fileNamed('Pt 2 Build the Pyramid.rbxl') }, { intent: 'Pyramid reference captures' });
  assert.equal(ref.ok, true, JSON.stringify(ref));
  assert.equal(ref.kind, 'reference');
  assert.equal(ref.reference, 'Pt 2 Build the Pyramid');
  assert.match(ref.file, /\/pt-2-build-the-pyramid-\d{8}-\d{6}\.v3\.rbxl$/, 'the copy file is named after the reference');
  assert.ok(isTestCopyFile(ref.file), 'still a gateway copy file');
  const target = ref.opened.target_studio_id;
  assert.deepEqual(s.tc.copies.testCopyOf(target), { machine: 'agent', file: ref.file, pid: s.tc.copies.testCopyOf(target).pid, launchedAt: s.tc.copies.testCopyOf(target).launchedAt, purpose: 'Pyramid reference captures', project: null, placeId: null, kind: 'reference', reference: 'Pt 2 Build the Pyramid' });
  assert.deepEqual(s.tc.copies.list().map((c) => [c.kind, c.reference]), [['reference', 'Pt 2 Build the Pyramid']]);
  // The project's own places stay test copies: its folder, its name or a word of it, a place it serves, a name that says nothing.
  const repo = path.join(s.dataDir, fs.readdirSync(s.dataDir).find((n) => n.startsWith('repo-')));
  fs.writeFileSync(path.join(repo, 'anything.rbxl'), '<roblox place bytes>');
  for (const own of [path.join(repo, 'anything.rbxl'), fileNamed('Hollow Game backup.rbxl'), fileNamed('Hollow.rbxl'), fileNamed('555.rbxl'), fileNamed('Saved 20261205.rbxl'), fileNamed('place.rbxlx')]) {
    const r = await s.open({ project: 'harbor', place_file: own, open: false });
    assert.equal(r.ok, true, own);
    assert.equal(r.kind, undefined, `${path.basename(own)} is the project's own place`);
  }
  assert.equal((await s.open({ project: 'harbor', place_file: fileNamed('Obby Reference Map.rbxl'), open: false })).kind, 'reference');
  // The Devices card's "N of M" counts test copies only; the machine's cap counts both.
  const test1 = await s.open({ project: 'harbor' });
  assert.equal(test1.kind, undefined);
  assert.equal(s.tc.copies.openCount('agent', { kind: 'test' }), 1);
  assert.equal(s.tc.copies.openCount('agent', { kind: 'reference' }), 1);
  assert.equal(s.tc.copies.openCount('agent'), 2, 'testCopies.maxPerMachine counts the reference copy too');
  // It survives a restart as a reference copy.
  const again = createTestCopies({ ...s, now: s.clock.now, deps: { launch: s.launch, projects: { find: () => ({ error: 'x' }) } } });
  assert.deepEqual(again.copies.list().map((c) => c.kind), ['reference', 'test']);
});

test('TEST_COPIES_REFERENCE_NO_PROJECT: a place_file opens without a project, and no reference copy carries the name of one', async () => {
  const s = await setup();
  const fileNamed = (name) => { const f = path.join(s.dataDir, name); fs.writeFileSync(f, '<roblox place bytes>'); return f; };
  const alone = await s.open({ place_file: fileNamed('Signal order.rbxl'), purpose: 'Measure signal order' });
  assert.equal(alone.ok, true, JSON.stringify(alone));
  assert.deepEqual([alone.kind, alone.reference, alone.project, alone.repo, alone.hub_save], ['reference', 'Signal order', undefined, undefined, undefined]);
  assert.match(alone.file, /\/signal-order-\d{8}-\d{6}\.v3\.rbxl$/);
  assert.equal(s.tc.copies.testCopyOf(alone.opened.target_studio_id).project, null);
  // A project named for a file that is not its own leaves no trace of it either.
  const borrowed = await s.open({ project: 'harbor', place_file: fileNamed('Obby Reference Map.rbxl') });
  assert.deepEqual([borrowed.ok, borrowed.kind, borrowed.project, borrowed.repo], [true, 'reference', undefined, undefined]);
  assert.deepEqual(s.tc.copies.list().map((c) => [c.reference, c.project]), [['Signal order', undefined], ['Obby Reference Map', undefined]]);
  // With no project every file is only itself, one named like a project or saying nothing included.
  for (const name of ['Hollow Game backup.rbxl', 'Jungle Base.rbxl', 'place.rbxlx']) {
    const r = await s.open({ project: ' ', place_file: fileNamed(name), open: false });
    assert.deepEqual([r.ok, r.reference], [true, name.replace(/\.rbxlx?$/, '')], name);
  }
  // A published place and the harness still need the project they belong to.
  for (const args of [{}, { place_id: PLACE }]) {
    const r = await s.open(args);
    assert.deepEqual([r.ok, r.fault], [false, 'yours']);
    assert.match(r.error, /^Name the project to copy/);
  }
  assert.match((await s.open({ place_file: fileNamed('Signal order.rbxl'), harness: true })).error, /^harness: true writes in a project's/);
  assert.match((await s.open({ place_file: path.join(s.dataDir, 'gone.rbxl') })).error, /There is no file at/);
  assert.equal(s.roblox.calls.length, 0, 'nothing was downloaded');
  assert.deepEqual(s.tc.tools[0].inputSchema.required ?? [], [], 'the tool asks for no project');
});

test('machine choice: only machines that allow playtests; the hub is refused while one does', async () => {
  const s = await setup();
  const hub = await s.open({ project: 'harbor', machine: 'win' });
  assert.equal(hub.ok, false);
  assert.match(hub.error, /Playtests are not allowed on 'win'/);
  s.backends.find((b) => b.id === 'agent').state = 'down';
  const down = await s.open({ project: 'harbor' });
  assert.match(down.error, /'agent' allows playtests but is not connected right now/);
  assert.equal(s.hosts.get('agent').launches.length + s.hosts.get('win').launches.length, 0);
});

test('a signed-out playtest machine and a full one are refused before anything is built', async () => {
  const s = await setup();
  s.hosts.get('agent').logSignIn('dialog');
  const out = await s.open({ project: 'harbor' });
  assert.equal(out.signed_out, true);
  assert.match(out.error, /Studio on agent is signed out: sign in/);
  assert.equal(s.roblox.calls.length, 0, 'nothing downloaded');

  const full = await setup({ values: { machines: { agent: { 'machines.mode': 'both', 'testCopies.maxPerMachine': 1 } } } });
  full.hosts.get('agent').addProcess({ file: '/Users/tester/.rag/places/other-20261204-110000.v3.rbxl' }, 60);
  const t0 = full.clock.now();
  const r = await full.open({ project: 'harbor' });
  // TEST_COPIES_TICKET_AFTER_ROOM_WAIT: past the wait, a ticket that keeps its place, not a refusal.
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.status, 'queued');
  assert.equal(r.waiting_for, "'agent': 1 of 1 in use (1 left open with no copy of the gateway's)", 'it says what fills the machine');
  assert.match(r.ticket, /^tc_[0-9a-f]+$/);
  assert.equal(r.position, 1);
  assert.match(r.next, /open_test_copy \{ ticket: "tc_/);
  assert.equal(full.clock.now() - t0, 60_000, 'waited TEST_COPIES_ROOM_WAIT_MS for room first');
  assert.equal(full.roblox.calls.length, 0, 'nothing downloaded');
  assert.equal(full.hosts.get('agent').launches.length, 0);
  assert.deepEqual(await full.open({ project: 'harbor', ticket: r.ticket, release: true }), { ok: true, status: 'released', ticket: r.ticket });
  assert.equal(full.tc.copies.waitingForRoom(), 0);
});

const CAP = (n) => ({ values: { machines: { agent: { 'machines.mode': 'both', 'testCopies.maxPerMachine': n } } } });

test('a full machine holds the copy until one closes, then opens it, with the wait taken off the connect wait', async () => {
  const s = await setup(CAP(1));
  const host = s.hosts.get('agent');
  const other = host.addProcess({ file: '/Users/tester/.rag/places/other-20261204-110000.v3.rbxl' }, 60);
  void s.clock.sleep(12_000).then(() => host.stopStudio(other));
  const t0 = s.clock.now();
  const r = await s.open({ project: 'harbor' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.opened.status, 'connected');
  assert.equal(host.launches[0].at - t0, 15_000, 'opened at the first poll after the other copy closed');
  const holds = s.activity.list().filter((e) => e.kind === 'decision' && e.rule === 'testCopies.maxPerMachine' && e.action === 'hold');
  assert.equal(holds.length, 1, 'one hold Decision, not one per poll');
  assert.match(holds[0].summary, /Holding a test copy until room frees: 'agent': 1 of 1 in use \(1 left open with no copy of the gateway's\)/);
  assert.ok(s.activity.list().some((e) => e.type === 'test-copy' && /room for a test copy on 'agent' after waiting 15s/.test(e.message)));
});

test('copies being built or launched count against the limit, so agents asking together never overshoot it', async () => {
  const s = await setup(CAP(2));
  const results = await Promise.all([1, 2, 3].map((n) => s.open({ project: 'harbor', purpose: `run ${n}` })));
  assert.deepEqual(results.map((r) => r.opened?.status ?? r.status), ['connected', 'connected', 'queued'], JSON.stringify(results.map((r) => r.error ?? r.opened?.status)));
  assert.equal(s.hosts.get('agent').launches.length, 2, 'only two Studios were launched');
  assert.equal((await s.open({ project: 'harbor', ticket: results[2].ticket, release: true })).status, 'released');
});

test('a copy still being made (no file yet) is listed by beingMade with its purpose, so Devices shows every copy "N of M" counts (the user 2026-12-08)', async () => {
  let release = () => {};
  const gate = new Promise((r) => { release = r; });
  const roblox = fakeRoblox();
  const s = await setup({ deps: { fetch: async (url, init) => { if (String(url).startsWith('https://cdn.test/')) await gate; return roblox.fetch(url, init); } } });
  const opening = s.open({ project: 'harbor', purpose: 'Late-strike check' });
  for (const by = Date.now() + 60_000; !s.tc.copies.beingMade().length && Date.now() < by;) await new Promise((r) => setImmediate(r));
  const [made] = s.tc.copies.beingMade();
  assert.ok(made, 'listed while it downloads');
  assert.deepEqual([made.machine, made.target, made.file, made.purpose, made.project, made.placeId, made.state, made.kind], ['agent', '', '', 'Late-strike check', 'Hollow Game', '555', 'starting', 'test']);
  assert.equal(s.tc.copies.openCount('agent', { kind: 'test' }), 1, 'the count it matches');
  assert.equal(s.tc.copies.list().length, 0, 'not on the registry list yet');
  release();
  assert.equal((await opening).ok, true);
  assert.deepEqual(s.tc.copies.beingMade(), [], 'gone once it has a file');
});

test("a copy whose file is there and whose launch still waits its turn, or fails, is on its way until the opening ends: its machine's app waits to update (DEVICES_UPDATES_WAIT_FOR_TESTS)", async () => {
  const values = { machines: { agent: { 'machines.mode': 'both', 'testCopies.maxPerMachine': 4, 'studio.launch.gapMs': 15_000 } } };
  const s = await setup({ values });
  const host = s.hosts.get('agent');
  /** @type {*[]} */ const seen = [];
  const look = (/** @type {string} */ at) => seen.push([at, s.tc.copies.beingMade().length, s.launch.launcher.summary().active.length, s.tc.copies.comingCount('agent'), s.launch.launcher.openingOn('agent')]);
  assert.equal((await s.open({ project: 'harbor', purpose: 'first' })).opened.status, 'connected');
  assert.deepEqual([s.tc.copies.comingCount('agent'), s.launch.launcher.openingOn('agent')], [0, 0], 'an open copy is not on its way');

  // The second copy waits for the gap after the first launch: its file is there, and there is no Studio of it yet.
  const launch = host.launch.bind(host);
  const list = host.listStudioProcesses.bind(host);
  let gap = false;
  const holds = () => s.activity.list().filter((e) => e.kind === 'decision' && e.rule === 'studio.launch.gapMs' && e.action === 'hold').length;
  const before = holds();
  host.listStudioProcesses = async (/** @type {*} */ o) => { if (!gap && holds() > before) { gap = true; look('gap'); } return list(o); };
  host.launch = async (/** @type {*} */ ...a) => { look('launch'); return /** @type {*} */ (launch)(...a); };
  assert.equal((await s.open({ project: 'harbor', purpose: 'second' })).opened.status, 'connected');
  assert.deepEqual(seen, [['gap', 0, 0, 1, 1], ['launch', 0, 0, 1, 1]], 'neither beingMade nor the launches say so: the two counts do');
  assert.deepEqual([s.tc.copies.comingCount('agent'), s.launch.launcher.openingOn('agent')], [0, 0], 'over once it is open');
  assert.equal(s.tc.copies.comingCount('win'), 0, 'on its own machine only');

  // An opening that fails ends too: nothing waits for it forever.
  host.launch = async () => { throw new Error('the link closed'); };
  assert.equal((await s.open({ project: 'harbor', purpose: 'third' })).ok, false);
  assert.deepEqual([s.tc.copies.comingCount('agent'), s.launch.launcher.openingOn('agent')], [0, 0], 'over once it failed');
});

test("a plain place waiting for its launch turn counts as a Studio on its way (openingOn), so its machine's app waits to update", async () => {
  const s = await setup();
  const host = s.hosts.get('agent');
  const launch = host.launch.bind(host);
  /** @type {number[]} */ const seen = [];
  host.launch = async (/** @type {*} */ ...a) => { seen.push(s.launch.launcher.openingOn('agent'), s.launch.launcher.openingOn('win')); return /** @type {*} */ (launch)(...a); };
  assert.equal((await s.launch.launcher.open({ machine: 'agent', place_id: PLACE })).status, 'connected');
  assert.deepEqual(seen, [1, 0]);
  assert.equal(s.launch.launcher.openingOn('agent'), 0);
});

test("a run_playtest copy carries its run's id (Room.run) while being made and once open, so Devices shows the copies of one run as its parts (the user 2026-12-08: \"why is this duped\")", async () => {
  let release = () => {};
  const gate = new Promise((r) => { release = r; });
  const roblox = fakeRoblox();
  const s = await setup({ deps: { fetch: async (url, init) => { if (String(url).startsWith('https://cdn.test/')) await gate; return roblox.fetch(url, init); } } });
  const opening = s.tc.copies.open({ project: 'harbor', purpose: 'Prove dash' }, { room: { run: 'run_abc' } });
  for (const by = Date.now() + 60_000; !s.tc.copies.beingMade().length && Date.now() < by;) await new Promise((r) => setImmediate(r));
  assert.equal(s.tc.copies.beingMade()[0]?.run, 'run_abc', 'being made');
  release();
  await opening;
  assert.equal(s.tc.copies.list()[0]?.run, 'run_abc', 'open');
  const plain = await s.open({ project: 'harbor', purpose: 'not a run' });
  assert.equal(plain.ok, true);
  assert.equal(s.tc.copies.list().find((c) => c.purpose === 'not a run')?.run, undefined, "open_test_copy's own copies have none");
});

test("a multi-client test's server and clients take room as copies (TEST_COPIES_COUNT_PLAY_PROCESSES); its copy finds and ends them, and closing the copy ends them first (STUDIO_CLOSE_ENDS_PLAY_CHILDREN)", async () => {
  const s = await setup(CAP(3));
  const host = s.hosts.get('agent');
  const a = await s.open({ project: 'harbor', purpose: 'duel' });
  assert.equal(a.ok, true, JSON.stringify(a));
  const id = a.opened.target_studio_id;
  const copyPid = [...host.processes.values()].find((p) => p.file === a.file).pid;
  const [server, ...players] = host.addPlayTest(copyPid, 2);
  assert.deepEqual(await s.tc.copies.playChildren(id), { ok: true, pids: [...players, server] });
  // A server and two clients: three of three (Alex 2026-12-26); the copy's idle Edit window is not one more.
  const b = await s.open({ project: 'harbor', purpose: 'next' });
  assert.equal(b.status, 'queued', 'three of three: it waits its turn');
  assert.equal(b.waiting_for, "'agent': 3 of 3 in use (1 open, 2 more for a multiplayer test's server and players)");
  assert.equal((await s.open({ project: 'harbor', ticket: b.ticket, release: true })).status, 'released');
  // Ended on their own, the copy stays open.
  assert.deepEqual(await s.tc.copies.stopPlayChildren(id), { ok: true, stopped: [...players, server] });
  assert.deepEqual(await s.tc.copies.playChildren(id), { ok: true, pids: [] });
  assert.ok(host.processes.has(copyPid));
  // close_studio on a copy still running a test ends the test's Studios too.
  const again = host.addPlayTest(copyPid, 2);
  const closed = await s.close(id);
  assert.equal(closed.closed, true, JSON.stringify(closed));
  for (const pid of [copyPid, ...again]) assert.equal(host.processes.has(pid), false, `pid ${pid} is gone`);
  assert.deepEqual(await s.tc.copies.playChildren(id), { ok: true, pids: [] });
  assert.deepEqual(await s.tc.copies.playChildren('agent:nope'), { ok: false, error: "'agent:nope' is not a test copy the gateway opened." });
});

test('a copy closed with close_studio wakes an agent waiting for room at once', async () => {
  const s = await setup(CAP(1));
  const a = await s.open({ project: 'harbor' });
  assert.equal(a.ok, true);
  void s.clock.sleep(2_000).then(() => s.close(a.opened.target_studio_id));
  const b = await s.open({ project: 'harbor' });
  assert.equal(b.ok, true, JSON.stringify(b));
  assert.ok(s.activity.list().some((e) => e.type === 'test-copy' && /after waiting 2s/.test(e.message)), 'woken at the close, not at the next 5 s poll');
});

test('room is first come first served: run_playtest waits until room frees (no 60 s give-up) and hears its place; an update ends its wait', async () => {
  const s = await setup(CAP(1));
  const host = s.hosts.get('agent');
  const holder = host.addProcess({ file: '/Users/tester/.rag/places/other-20261204-110000.v3.rbxl' }, 60);
  const t0 = s.clock.now();
  const claimed = [];
  // An agent's open_test_copy asks first; run_playtest asks 5 s later and waits for as long as it takes.
  const first = s.open({ project: 'harbor', purpose: 'first' });
  const places = [];
  const runner = s.clock.sleep(5_000).then(() => s.tc.copies.open({ project: 'harbor', purpose: 'runner' }, {
    room: { waitMs: Infinity, onWait: (at) => places.push(at.position), onClaimed: () => claimed.push(['runner', s.clock.now() - t0]), onLaunched: () => claimed.push(['launched', s.clock.now() - t0]) },
  }));
  // The holder closes at 30 s: the room is the first asker's, even though the runner looks too.
  void s.clock.sleep(30_000).then(() => host.stopStudio(holder));
  const a = await first;
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(a.purpose, 'first');
  assert.equal(places[0], 2, 'the runner was second in line');
  // The first copy closes after 5 minutes: the runner, still waiting well past TEST_COPIES_ROOM_WAIT_MS, takes it.
  void s.clock.sleep(300_000).then(() => s.close(a.opened.target_studio_id));
  const r = await runner;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(claimed[0][1] >= 300_000, `waited ${claimed[0][1]} ms, past the 60 s`);
  assert.equal(places.at(-1), 1, 'first in line once the other copy had its room');
  assert.deepEqual(claimed.map((c) => c[0]), ['runner', 'launched'], 'onLaunched reaches the launcher (run_playtest frees its open chain there)');
  assert.equal(s.tc.copies.waitingForRoom(), 0);

  // An update: giveUp ends a wait with its reason, and the line moves on.
  let reason = null;
  const ended = s.tc.copies.open({ project: 'harbor', purpose: 'queued' }, { room: { waitMs: Infinity, giveUp: () => reason } });
  void s.clock.sleep(20_000).then(() => { reason = 'The gateway is updating; nothing ran. Re-run in a few minutes.'; s.tc.copies.wakeWaiters(); });
  assert.deepEqual(await ended, { ok: false, error: 'The gateway is updating; nothing ran. Re-run in a few minutes.', ended: true });
  assert.equal(s.tc.copies.waitingForRoom(), 0);
});

test('a machine with no Studio open lists no tools: a copy opens there and waits for the list it brings before anything runs in it (edu 2026-12-25)', async () => {
  const seen = [];
  const s = await setup({ deps: { injectHarness: async () => { seen.push(agent.tools.length); return { ok: true }; } } });
  const agent = s.backends.find((b) => b.id === 'agent');
  const listed = agent.tools;
  agent.tools = [];
  let asked = 0;
  agent.listToolsIfEmpty = async () => { if (++asked === 3) agent.tools = listed; return agent.tools.length > 0; };
  assert.deepEqual(s.tc.copies.playtestMachines(), ['agent']);
  const r = await s.open({ project: 'harbor', machine: 'agent', harness: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(asked, 3, 'asked until the tools were listed');
  assert.deepEqual(seen, [listed.length], 'the harness went in only once they were');

  // Never listed: the wait ends and the copy still answers.
  agent.tools = [];
  agent.listToolsIfEmpty = async () => false;
  const t0 = s.clock.now();
  const late = await s.open({ project: 'harbor', machine: 'agent' });
  assert.ok(late.opened.target_studio_id, JSON.stringify(late));
  assert.ok(s.clock.now() - t0 >= TEST_COPIES_TOOLS_LISTED_WAIT_MS);
});

test('several machines: a copy asked for one machine waits only behind copies that want the same room; a full Mac never holds one for a Windows PC (Alex 2026-12-07)', async () => {
  const s = await setup({
    machines: [{ id: 'win' }, { id: 'agent', os: 'mac', remote: true }, { id: 'home', os: 'windows', remote: true }],
    values: { machines: { agent: { 'machines.mode': 'both', 'testCopies.maxPerMachine': 1 }, home: { 'machines.mode': 'both' } } },
  });
  assert.deepEqual(s.tc.copies.playtestMachines(), ['agent', 'home'], 'the hub and machines without Playtests here never take run_playtest slots');
  // home's list lacks execute_luau (2026-12-07 11:57Z): it takes no copies until it has it.
  const home = s.backends.find((b) => b.id === 'home');
  const listed = home.tools;
  assert.deepEqual(s.tc.copies.machinesAway(), []);
  home.tools = [{ name: 'list_roblox_studios' }];
  assert.deepEqual(s.tc.copies.playtestMachines(), ['agent']);
  assert.deepEqual(s.tc.copies.machinesAway(), [{ machine: 'home', reason: "'home' lists no execute_luau yet (its Studio tools are not listed)" }], 'the machines that take playtests but not now, for a waiting run to name');
  const refused = await s.tc.copies.open({ project: 'harbor', machine: 'home' });
  assert.equal(refused.ok, false);
  assert.match(String(refused.error), /'home' lists no execute_luau yet/);
  home.tools = listed;
  const mac = s.hosts.get('agent');
  const holder = mac.addProcess({ file: '/Users/tester/.rag/places/other-20261207-110000.v3.rbxl' }, 60);
  const places = [];
  const forMac = s.tc.copies.open({ project: 'harbor', purpose: 'mac run', machine: 'agent' }, { room: { waitMs: Infinity, onWait: (at) => places.push(at.position) } });
  await s.clock.sleep(1_000);
  assert.equal(s.tc.copies.waitingForRoom(), 1);
  const forHome = await s.tc.copies.open({ project: 'harbor', purpose: 'home run', machine: 'home' }, { room: { waitMs: Infinity } });
  assert.equal(forHome.ok, true, JSON.stringify(forHome));
  assert.equal(forHome.machine, 'home');
  assert.ok(forHome.opened.target_studio_id.startsWith('home:'));
  // One that may go anywhere takes no room that frees on the Mac ahead of it (home is full too by now).
  const anywhere = s.tc.copies.open({ project: 'harbor', purpose: 'any' }, { room: { waitMs: Infinity } });
  void s.clock.sleep(10_000).then(() => mac.stopStudio(holder));
  const m = await forMac;
  assert.equal(m.ok, true, JSON.stringify(m));
  assert.equal(m.machine, 'agent');
  assert.deepEqual([...new Set(places)], [1], 'first in its own line all along');
  assert.equal((await anywhere).ok, true);
});

test('a copy asked for a full machine holds nobody else: one that may go anywhere takes the room of another machine, never the room kept for the one ahead, and those behind it move too', async (t) => {
  const s = await setup({
    machines: [{ id: 'win' }, { id: 'agent', os: 'mac', remote: true }, { id: 'home', os: 'windows', remote: true }],
    values: { machines: { agent: { 'machines.mode': 'both', 'testCopies.maxPerMachine': 1 }, home: { 'machines.mode': 'both', 'testCopies.maxPerMachine': 2 } } },
  });
  const mac = s.hosts.get('agent');
  const holder = mac.addProcess({ file: '/Users/tester/.rag/places/other-20261207-110000.v3.rbxl' }, 60);
  /** Ends every wait when the test ends, so a failure is told instead of hanging. @type {string|null} */
  let over = null;
  t.after(() => { over = 'the test is over'; s.tc.copies.wakeWaiters(); });
  const wait = (/** @type {Record<string, *>} */ args, /** @type {*[]} */ why = []) => s.tc.copies.open({ project: 'harbor', ...args }, { room: { waitMs: Infinity, giveUp: () => over, onWait: (/** @type {*} */ at) => why.push(at) } });
  const forMac = wait({ machine: 'agent' });
  await s.clock.sleep(1_000);
  assert.equal(s.tc.copies.waitingForRoom(), 1);
  // The Mac is full and has someone waiting; home has room for two.
  const both = Promise.all([wait({}), wait({ machine: 'home' })]);
  const stuck = setTimeout(() => { over = 'still waiting behind the one for the Mac'; s.tc.copies.wakeWaiters(); }, 5_000);
  const [anywhere, forHome] = await both;
  clearTimeout(stuck);
  assert.deepEqual([anywhere.ok, anywhere.machine, forHome.ok, forHome.machine], [true, 'home', true, 'home'], JSON.stringify([anywhere, forHome]));
  assert.equal(s.tc.copies.waitingForRoom(), 1, 'only the one for the Mac still waits');

  // Every machine full: the next one that may go anywhere looks first when the Mac frees, and leaves it to the one ahead.
  /** @type {*[]} */
  const why = [];
  const next = wait({}, why);
  await s.clock.sleep(1_000);
  assert.equal(s.tc.copies.waitingForRoom(), 2);
  mac.stopStudio(holder);
  const m = await forMac;
  assert.deepEqual([m.ok, m.machine], [true, 'agent'], JSON.stringify(m));
  assert.equal(s.tc.copies.waitingForRoom(), 1, 'the newcomer did not take the room on the Mac');
  assert.match(why.at(-1).why, /'home': 2 of 2 in use/);
  await s.close(anywhere.opened.target_studio_id);
  const n = await next;
  assert.deepEqual([n.ok, n.machine], [true, 'home'], JSON.stringify(n));
});

/**
 * Collects a ticket's copy: asks with no wait until it is made. (A long wait_seconds would let the fake clock run ahead
 * of the copy's real file work, as nothing else waits on it.) @param {*} s @param {string} ticket
 */
async function collect(s, ticket) {
  let got = null;
  for (const by = Date.now() + 60_000; Date.now() < by;) {
    got = await s.open({ project: 'harbor', ticket, wait_seconds: 0 });
    if (got.status !== 'queued' && got.status !== 'opening') return got;
    await new Promise((r) => setTimeout(r, 5));
  }
  return got;
}

test('TEST_COPIES_TICKET_AFTER_ROOM_WAIT: an open_test_copy behind others answers a ticket with its place; it keeps that place, and collecting it answers the copy once room frees', async () => {
  const s = await setup(CAP(1));
  const host = s.hosts.get('agent');
  const holder = host.addProcess({ file: '/Users/tester/.rag/places/other-20261204-110000.v3.rbxl' }, 60);
  const ahead = s.tc.copies.open({ project: 'harbor', purpose: 'ahead' }, { room: { waitMs: 120_000 } });
  const behind = await s.clock.sleep(1_000).then(() => s.open({ project: 'harbor', purpose: 'behind' }));
  assert.equal(behind.ok, true, JSON.stringify(behind));
  assert.equal(behind.status, 'queued');
  assert.equal(behind.position, 2, 'second in line');
  assert.equal(behind.waited_seconds, 60);
  // Not done yet: the ticket answers its progress after the wait asked for.
  const progress = await s.open({ project: 'harbor', ticket: behind.ticket, wait_seconds: 10 });
  assert.equal(progress.status, 'queued');
  assert.equal(progress.ticket, behind.ticket);
  assert.equal((await ahead).ok, false, 'the one ahead ran out of its own wait');
  // Room frees: the ticket's copy opens, and collecting it answers the copy.
  void s.clock.sleep(5_000).then(() => host.stopStudio(holder));
  const got = await collect(s, behind.ticket);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(got.ticket, behind.ticket);
  assert.equal(got.opened.status, 'connected');
  assert.equal(got.purpose, 'behind');
  // Collected: the ticket is gone.
  const again = await s.open({ project: 'harbor', ticket: behind.ticket });
  assert.equal(again.ok, false);
  assert.match(again.error, /is not known/);
});

test('a place file of a ticket is needed while it waits for room (core/callerFiles.js keeps the copy of it)', async () => {
  const s = await setup(CAP(1));
  s.hosts.get('agent').addProcess({ file: '/Users/tester/.rag/places/other-20261204-110000.v3.rbxl' }, 60);
  const dir = fs.mkdtempSync(path.join(s.dataDir, 'art-'));
  const file = path.join(dir, 'harbor.rbxl');
  fs.writeFileSync(file, 'x');
  assert.equal(s.tc.copies.readsFrom(dir), false);
  const t = await s.open({ place_file: file });
  assert.equal(t.status, 'queued', JSON.stringify(t));
  assert.deepEqual([s.tc.copies.readsFrom(dir), s.tc.copies.readsFrom(s.dataDir + 'x')], [true, false]);
  await s.open({ ticket: t.ticket, release: true });
  assert.equal(s.tc.copies.readsFrom(dir), false);
});

test('a ticket whose copy already has room is not released: it is collected and closed', async () => {
  const s = await setup(CAP(1));
  const host = s.hosts.get('agent');
  const holder = host.addProcess({ file: '/Users/tester/.rag/places/other-20261204-110000.v3.rbxl' }, 60);
  const t = await s.open({ project: 'harbor' });
  assert.equal(t.status, 'queued');
  host.stopStudio(holder);
  const got = await collect(s, t.ticket);
  assert.equal(got.opened.status, 'connected', JSON.stringify(got));
  assert.equal((await s.close(got.opened.target_studio_id)).closed, true);
});

test('a ticket given up just as room frees opens no copy: the room goes to the next one', async () => {
  const s = await setup(CAP(1));
  const host = s.hosts.get('agent');
  const holder = host.addProcess({ file: '/Users/tester/.rag/places/other-20261204-110000.v3.rbxl' }, 60);
  const t = await s.open({ project: 'harbor' });
  assert.equal(t.status, 'queued');
  // The look that finds the freed room is under way (the process list is being read) as the release comes in.
  const list = host.listStudioProcesses.bind(host);
  /** @type {() => void} */
  let read = () => {};
  /** @type {() => void} */
  let looking = () => {};
  const started = new Promise((r) => { looking = () => r(null); });
  host.listStudioProcesses = async () => { looking(); await new Promise((r) => { read = () => r(null); }); return list(); };
  host.processes.delete(holder);
  s.tc.copies.wakeWaiters();
  await started;
  const release = s.open({ project: 'harbor', ticket: t.ticket, release: true });
  await new Promise((r) => setImmediate(r));
  host.listStudioProcesses = list;
  read();
  assert.deepEqual(await release, { ok: true, status: 'released', ticket: t.ticket });
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual([host.launches.length, host.files.size, s.tc.copies.openCount('agent'), s.tc.copies.waitingForRoom()], [0, 0, 0, 0]);
  assert.equal((await s.open({ project: 'harbor' })).opened.status, 'connected', 'the room is free');
});

test('a copy waiting in line keeps its place while its machine is only disconnected, says so, and opens once it is back; a setting that rules it out still ends the wait', async () => {
  const s = await setup(CAP(1));
  const host = s.hosts.get('agent');
  const holder = host.addProcess({ file: '/Users/tester/.rag/places/other-20261204-110000.v3.rbxl' }, 60);
  const t = await s.open({ project: 'harbor' });
  assert.equal(t.status, 'queued');
  const backend = s.router.backends.get('agent');
  backend.state = 'down';
  const down = await s.open({ project: 'harbor', ticket: t.ticket, wait_seconds: 30 });
  assert.deepEqual([down.status, down.position, down.waiting_for], ['queued', 1, "'agent' is not connected"]);
  // Looked at every few seconds, written to Activity once.
  const kept = () => s.activity.list().filter((e) => /keeps its place in line: 'agent' is not connected/.test(e.message ?? '')).length;
  assert.equal(kept(), 1);
  assert.equal(s.decisions().filter((d) => d.rule === 'machines.mode').length, 0, 'no refusal');
  backend.state = 'connected';
  host.processes.delete(holder);
  const got = await collect(s, t.ticket);
  assert.equal(got.opened?.status, 'connected', JSON.stringify(got));

  // Its Mode no longer takes playtests: waiting cannot help, so the ticket says so.
  const next = await s.open({ project: 'harbor' });
  assert.equal(next.status, 'queued');
  s.rules.useValues({ machines: { agent: { 'machines.mode': 'off' } } });
  const refused = await collect(s, next.ticket);
  assert.equal(refused.ok, false);
  assert.match(refused.error, /No machine is in Playtests or Both mode/);
});

test('a copy waiting for a machine that is away holds back no copy that may go to another; one not in line yet is told at once', async () => {
  const s = await setup({
    machines: [{ id: 'win' }, { id: 'agent', os: 'mac', remote: true }, { id: 'igloo', remote: true }],
    values: { machines: { agent: { 'machines.mode': 'both', 'testCopies.maxPerMachine': 1 }, igloo: { 'machines.mode': 'both' } } },
  });
  s.hosts.get('agent').addProcess({ file: '/Users/tester/.rag/places/other-20261204-110000.v3.rbxl' }, 60);
  const t = await s.open({ project: 'harbor', machine: 'agent' });
  assert.equal(t.status, 'queued');
  s.router.backends.get('agent').state = 'down';
  await s.open({ project: 'harbor', ticket: t.ticket, wait_seconds: 10 });
  const any = await s.open({ project: 'harbor' });
  assert.deepEqual([any.machine, any.opened?.status], ['igloo', 'connected'], JSON.stringify(any));
  await s.open({ project: 'harbor', ticket: t.ticket, release: true });
  const named = await s.open({ project: 'harbor', machine: 'agent' });
  assert.equal(named.ok, false);
  assert.match(named.error, /^'agent' allows playtests but is not connected right now/);
});

/** The gateway restarts: its test copies feature stops, and a new one starts on the same data folder. @param {*} s @param {*} [tc] */
async function restartGateway(s, tc = s.tc) {
  tc.stop();
  const next = createTestCopies({ ...s, now: s.clock.now, deps: s.tcDeps });
  await next.start();
  return { ...s, tc: next, open: async (/** @type {*} */ args) => (await next.tools[0].handler(args)).structuredContent };
}

test('tickets outlive a gateway restart: each keeps its place, its wait goes on, and its copy opens as it was asked for', async () => {
  const s = await setup(CAP(1));
  const host = s.hosts.get('agent');
  const holder = host.addProcess({ file: '/Users/tester/.rag/places/other-20261204-110000.v3.rbxl' }, 60);
  const first = await s.open({ project: 'harbor' }, { intent: 'Verify the first fix' });
  const second = await s.open({ project: 'harbor', purpose: 'second' });
  assert.deepEqual([first.position, second.position], [1, 2]);
  // An agent waiting on its ticket hears where it stands as the gateway stops.
  const waiting = s.open({ project: 'harbor', ticket: second.ticket, wait_seconds: 3000 });
  await new Promise((r) => setImmediate(r));
  const saves = s.studios.saved.length;
  s.router.backends.get('agent').state = 'connecting';
  const g = await restartGateway(s);
  try {
    const told = await waiting;
    assert.deepEqual([told.ok, told.status, told.ticket], [true, 'queued', second.ticket]);
    assert.equal(g.tc.copies.waitingForRoom(), 2);
    // Asked before the machines are back: still in line, behind the same one. A newcomer goes last.
    assert.deepEqual([(await g.open({ project: 'harbor', ticket: second.ticket, wait_seconds: 0 })).position, (await g.open({ project: 'harbor', ticket: first.ticket, wait_seconds: 0 })).position], [2, 1]);
    s.router.backends.get('agent').state = 'connected';
    host.processes.delete(holder);
    const a = await collect(g, first.ticket);
    assert.equal(a.opened?.status, 'connected', JSON.stringify(a));
    assert.equal(a.purpose, 'Verify the first fix');
    assert.equal(s.studios.saved.length, saves, 'the save made before it joined the line is not made again');
    assert.equal((await g.open({ project: 'harbor', ticket: second.ticket, wait_seconds: 0 })).status, 'queued', 'one at a time');
    await s.close(a.opened.target_studio_id);
    const b = await collect(g, second.ticket);
    assert.deepEqual([b.opened?.status, b.purpose], ['connected', 'second'], JSON.stringify(b));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.dataDir, 'test-copy-tickets.json'), 'utf8')).tickets, [], 'collected');
  } finally { g.tc.stop(); }
});

test('a tickets file that cannot be read at start is reported and left as it is; new copies still open', async () => {
  const s = await setup(CAP(1));
  const file = path.join(s.dataDir, 'test-copy-tickets.json');
  fs.writeFileSync(file, '{"tickets": [');
  const g = await restartGateway(s);
  try {
    assert.ok(s.activity.list().some((e) => /Could not read .*test-copy-tickets\.json/.test(e.message ?? e.summary ?? '')));
    s.hosts.get('agent').addProcess({ file: '/Users/tester/.rag/places/other-20261204-110000.v3.rbxl' }, 60);
    assert.equal((await g.open({ project: 'harbor' })).status, 'queued');
    assert.equal(fs.readFileSync(file, 'utf8'), '{"tickets": [');
  } finally { g.tc.stop(); }
});

test("a ticket whose copy was opening as the gateway restarted: the copy it launched, with what may be missing in it; not launched yet, it goes first in line; closed since, it says so", async () => {
  const s = await setup(CAP(1));
  const host = s.hosts.get('agent');
  const holder = host.addProcess({ file: '/Users/tester/.rag/places/other-20261204-110000.v3.rbxl' }, 60);
  const t = await s.open({ project: 'harbor', harness: true });
  const behind = await s.open({ project: 'harbor', purpose: 'behind' });
  // Stopped after the launch, before the copy's answer was kept: the tickets file still says opening.
  const file = path.join(s.dataDir, 'test-copy-tickets.json');
  host.processes.delete(holder);
  const got = await collect(s, t.ticket);
  assert.equal(got.opened?.status, 'connected', JSON.stringify(got));
  s.tc.stop();
  const kept = JSON.parse(fs.readFileSync(file, 'utf8')).tickets;
  const row = { id: t.ticket, state: 'opening', since: new Date(s.clock.now()).toISOString(), intent: null, args: { project: 'harbor', harness: true }, saved: null, launched: null, answer: null };
  fs.writeFileSync(file, JSON.stringify({ tickets: [row, ...kept] }));
  const g = await restartGateway(s);
  try {
    const answer = await g.open({ project: 'harbor', ticket: t.ticket, wait_seconds: 0 });
    assert.deepEqual([answer.ok, answer.opened.target_studio_id, answer.file], [true, got.opened.target_studio_id, got.file]);
    assert.match(answer.warning, /The gateway restarted while this copy was opening.*Run sync_test_copy .*PlayTest harness may be missing/);
  } finally { g.tc.stop(); }

  // Its copy closed meanwhile.
  await s.close(got.opened.target_studio_id);
  const rest = JSON.parse(fs.readFileSync(file, 'utf8')).tickets;
  fs.writeFileSync(file, JSON.stringify({ tickets: [{ ...row, launched: { machine: 'agent', file: got.file } }, { ...row, id: 'tc_new' }, ...rest] }));
  host.addProcess({ file: '/Users/tester/.rag/places/other-20261204-110000.v3.rbxl' }, 60);
  const h = await restartGateway(s, g.tc);
  try {
    const closed = await h.open({ project: 'harbor', ticket: t.ticket, wait_seconds: 0 });
    assert.equal(closed.ok, false);
    assert.match(closed.error, /restarted while this copy was opening on 'agent', and it has closed since/);
    const at = async (/** @type {string} */ id) => (await h.open({ project: 'harbor', ticket: id, wait_seconds: 0 })).position;
    assert.deepEqual([await at('tc_new'), await at(behind.ticket)], [1, 2], 'nothing launched for it: first in line');
    assert.match((await h.open({ project: 'harbor', ticket: 'tc_never' })).error, /is not known: it was collected or given up already, or it is not from open_test_copy/);
  } finally { h.tc.stop(); }
});

test('the snapshot hash is the bytes\' own sha256, streamed; each copy downloads the place again', async () => {
  let version = 1;
  const roblox = fakeRoblox();
  // The place's latest saved version: its bytes change when version does.
  const fetch = async (url, init) => (String(url).startsWith('https://cdn.test/place/') ? new Response(Buffer.from(`<roblox place v${version}>`)) : roblox.fetch(url, init));
  const s = await setup({ deps: { fetch } });
  const r = await s.open({ project: 'harbor' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.snapshot.sha256, createHash('sha256').update('<roblox place v1>').digest('hex'));
  version = 2;
  const next = await s.open({ project: 'harbor' });
  assert.equal(next.snapshot.sha256, createHash('sha256').update('<roblox place v2>').digest('hex'));
});

test('with two machines allowed, the one with fewer copies takes it', async () => {
  const s = await setup({
    machines: [{ id: 'win' }, { id: 'agent', os: 'mac', remote: true }, { id: 'mac2', os: 'mac', remote: true }],
    values: { machines: { agent: { 'machines.mode': 'both' }, mac2: { 'machines.mode': 'both' } } },
  });
  const a = await s.open({ project: 'harbor' });
  s.clock.advance(1000);
  const b = await s.open({ project: 'harbor' });
  assert.deepEqual([a.machine, b.machine], ['agent', 'mac2']);
});

test('playtests.order (Alex 2026-12-07): open_test_copy fills the first machine in the order, then the next once it is full, each pick a Decision', async () => {
  const s = await setup({
    machines: [{ id: 'win' }, { id: 'agent', os: 'mac', remote: true }, { id: 'mac2', os: 'mac', remote: true }],
    values: { global: { 'playtests.order': ['mac2', 'agent'] }, machines: { agent: { 'machines.mode': 'both' }, mac2: { 'machines.mode': 'both', 'testCopies.maxPerMachine': 2 } } },
  });
  const got = [];
  for (let i = 0; i < 3; i++) { got.push((await s.open({ project: 'harbor' })).machine); s.clock.advance(1000); }
  assert.deepEqual(got, ['mac2', 'mac2', 'agent'], 'mac2 first however many copies it has; the Mac once it is full');
  const picks = s.activity.list().filter((e) => e.rule === 'playtests.order').map((e) => e.summary);
  assert.deepEqual(picks, ['picked mac2 (priority 1, 2 of 2 free)', 'picked mac2 (priority 1, 1 of 2 free)', 'picked agent (priority 2, 3 of 3 free)']);
});

test('a copy closed with close_studio is ended, its file deleted, and it leaves the list', async () => {
  const s = await setup();
  const r = await s.open({ project: 'harbor' });
  const id = r.opened.target_studio_id;
  const closed = await s.close(id);
  assert.equal(closed.closed, true, JSON.stringify(closed));
  assert.equal(closed.kind, 'test_copy');
  assert.equal(s.hosts.get('agent').files.has(r.file), false);
  assert.deepEqual(s.hosts.get('agent').stops.map((x) => x.file), [r.file]);
  assert.deepEqual(s.tc.copies.list(), []);
  assert.equal(s.launch.launcher.openedAs(id).outcome, 'closed');
});

test('STUDIO_CLOSE_EXACT_PROCESS_ONLY (EDU 2026-12-18): a copy whose window is still open but whose Studio names no place is refused, never forgotten as "already closed"', async () => {
  let status = 'idle';
  const s = await setup({ deps: { studioStatus: () => status } });
  const r = await s.open({ project: 'harbor' });
  const id = r.opened.target_studio_id;
  // Its Studio relaunched itself (a new pid) with a command line nothing reads; a play child names no place either.
  const host = s.hosts.get('agent');
  for (const [pid, p] of [...host.processes]) if (p.file === r.file) host.processes.delete(pid);
  host.addProcess({ commandLine: 'RobloxStudioBeta.exe -someFutureForm x -parentPid 3624', file: null });
  const refused = await s.tc.copies.closeCopy(id, 'idle');
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.closed, false);
  assert.match(refused.error, /still open, so it stays the gateway's copy/);
  assert.deepEqual(s.tc.copies.list().map((c) => c.target), [id], 'still counted, so the sweep keeps trying');
  assert.notEqual(s.launch.launcher.openedAs(id).outcome, 'closed');
  assert.ok(s.decisions().some((d) => d.constant === 'launches.STUDIO_CLOSE_EXACT_PROCESS_ONLY' && /no place or title/.test(d.summary)));
  // Once its window has left the list, a Studio that names no place is not it: let go as closed.
  status = 'gone';
  const gone = await s.tc.copies.closeCopy(id, 'idle');
  assert.equal(gone.ok, true, JSON.stringify(gone));
  assert.match(gone.message, /already closed/);
  assert.deepEqual(s.tc.copies.list(), []);
});

test('a copy whose window still answers is never "already closed", even when every other Studio there is known', async () => {
  let status = 'idle';
  const s = await setup({ deps: { studioStatus: () => status } });
  const r = await s.open({ project: 'harbor' });
  const id = r.opened.target_studio_id;
  // Its process is not the recorded one: the one left there names a place, as a Studio does whose place never opened.
  const host = s.hosts.get('agent');
  for (const [pid, p] of [...host.processes]) if (p.file === r.file) host.processes.delete(pid);
  host.addProcess({ placeId: 111, file: null });
  const refused = await s.tc.copies.closeCopy(id, 'close_studio');
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.match(refused.error, /still open, so it stays the gateway's copy/);
  assert.deepEqual(s.tc.copies.list().map((c) => c.target), [id]);
  assert.deepEqual(host.stops, [], 'and no other Studio is ended for it');
  status = 'gone';
  assert.match((await s.tc.copies.closeCopy(id, 'close_studio')).message, /already closed/);
});

test('with Playtests here off everywhere no copy opens, the hub included (PLAYTESTS_NONE_ALLOWED_TEXT, Alex 2026-12-07)', async () => {
  const s = await setup({ values: {} });
  const r = await s.open({ project: 'harbor' });
  assert.equal(r.ok, false);
  assert.match(String(r.error), /^No machine is in Playtests or Both mode, so no test copy was opened\./);
  assert.deepEqual(s.tc.copies.list(), []);
  assert.deepEqual(s.tc.copies.playtestMachines(), [], 'run_playtest has no machine for its slots');
});

test('a copy on the hub (Alex turned Playtests here on for it) is built and opened in the data folder', async () => {
  const s = await setup({ values: { machines: { win: { 'machines.mode': 'both' } } } });
  const r = await s.open({ project: 'harbor' }, { rawArgs: { intent: 'hub run' } });
  assert.equal(r.machine, 'win');
  assert.ok(r.file.startsWith(path.join(s.dataDir, 'places', 'copies')));
  assert.ok(isTestCopyFile(r.file));
  assert.equal(r.opened.status, 'connected', JSON.stringify(r.opened));
  assert.equal(r.purpose, 'hub run');
  await s.close(r.opened.target_studio_id);
  assert.equal(fs.existsSync(r.file), false, 'the hub copy is deleted on close');
});

test('G3: an opened copy whose launch record is gone (pruned, or the launch never started) leaves the list and frees its slot', async () => {
  const s = await setup(CAP(1));
  const file = '/Users/tester/.rag/places/hollow-game-20261203-100000.v3.rbxl';
  fs.writeFileSync(path.join(s.dataDir, 'test-copies.json'), JSON.stringify({ copies: [{ machine: 'agent', file, target: 'agent:gone', pid: 42, placeId: '555', project: 'Hollow Game', purpose: 'old run', openedAt: '2026-12-03T10:00:00.000Z', opened: true }] }));
  const again = createTestCopies({ ...s, now: s.clock.now, deps: { launch: s.launch, signIn: null, projects: { find: () => ({ project: { id: 'harbor', name: 'Hollow Game' } }) }, fetch: s.roblox.fetch, credentials: () => ({ apiKey: 'KEY' }), sleep: async () => { throw new Error('waited for room'); } } });
  assert.deepEqual(again.copies.list(), [], 'not shown as starting for good');
  const r = await again.copies.open({ project: 'harbor', place_id: PLACE });
  assert.equal(r.ok, true, JSON.stringify(r));
});

test('G3: a copy that ended while nothing watched (gone from its machine\'s list) is freed by the next sweep', async () => {
  const s = await setup(CAP(1));
  const a = await s.open({ project: 'harbor' });
  assert.equal(a.ok, true);
  const host = s.hosts.get('agent');
  for (const [pid, p] of host.processes) if (p.file === a.file) host.processes.delete(pid);
  s.studios.remove(a.opened.target_studio_id);
  s.clock.advance(1000);
  assert.equal(s.tc.copies.list().length, 1, 'still counted until a list shows it gone');
  await s.tc.copies.sweep();
  assert.deepEqual(s.tc.copies.list(), []);
  assert.equal(s.launch.launcher.openedAs(a.opened.target_studio_id).outcome, 'closed');
  const b = await s.open({ project: 'harbor' });
  assert.equal(b.ok, true, JSON.stringify(b));
  assert.ok(!s.decisions().some((d) => d.rule === 'testCopies.maxPerMachine'), 'no wait for room');
});

test('TEST_COPIES_KEEP_RUNNING_UNLISTED (EDU 2026-12-11): a copy whose window leaves the list while its Studio runs stays the gateway\'s copy; once its Studio is gone it is let go', async () => {
  const s = await setup(CAP(1));
  const a = await s.open({ project: 'harbor' });
  const id = a.opened.target_studio_id;
  const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r)); };
  assert.equal(s.tc.copies.windowGone(id), true);
  assert.equal(s.tc.copies.windowGone('agent:not-a-copy'), false);
  await settle();
  // Its Studio still runs (its link dropped): still the gateway's copy, listed and closable, and its launch not settled.
  assert.deepEqual(s.tc.copies.list().map((c) => c.target), [id]);
  assert.ok(s.tc.copies.testCopyOf(id));
  assert.notEqual(s.launch.launcher.openedAs(id).outcome, 'closed');
  assert.ok(s.decisions().some((d) => d.constant === 'testCopies.TEST_COPIES_KEEP_RUNNING_UNLISTED' && /still runs on 'agent'/.test(d.summary)));
  // Said once per absence.
  s.tc.copies.windowGone(id);
  await settle();
  assert.equal(s.decisions().filter((d) => d.constant === 'testCopies.TEST_COPIES_KEEP_RUNNING_UNLISTED').length, 1);
  // copies.open with no ticket: the plain wait for room, refused after TEST_COPIES_ROOM_WAIT_MS.
  const b = await s.tc.copies.open({ project: 'harbor' });
  assert.equal(b.ok, false, 'it still holds the slot');
  assert.match(b.error, /'agent': 1 of 1 in use \(1 open\)/);

  // Its Studio is gone (crashed): let go, its slot free.
  const host = s.hosts.get('agent');
  for (const pid of [...host.processes.keys()]) host.processes.delete(pid);
  assert.equal(s.tc.copies.windowGone(id), true);
  await settle();
  assert.deepEqual(s.tc.copies.list(), []);
  assert.equal(s.launch.launcher.openedAs(id).outcome, 'closed');
});

test('a copy whose window leaves the list while the gateway is closing it is recorded as closed with its reason, never "test copy window gone" (EDU 2026-12-12: cancelled runs\' copies)', async () => {
  const s = await setup(CAP(1));
  const a = await s.open({ project: 'harbor' });
  const id = a.opened.target_studio_id;
  const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r)); };
  const host = s.hosts.get('agent');
  const stop = host.stopStudio.bind(host);
  /** @type {() => void} */
  let finish = () => {};
  const finished = new Promise((r) => { finish = () => r(undefined); });
  let gone = false;
  // Studio ends, and its window leaves the list, before the close call has answered.
  host.stopStudio = async (pid, o) => {
    const proc = host.processes.get(pid);
    host.processes.delete(pid);
    s.tc.copies.windowGone(id);
    await settle();
    gone = true;
    await finished;
    if (proc) host.processes.set(pid, proc);
    return stop(pid, o);
  };
  const closing = s.tc.copies.closeCopy(id, 'its run was cancelled by the session that started it');
  for (const by = Date.now() + 60_000; !gone && Date.now() < by;) await settle();
  assert.equal(gone, true, 'the window went away mid-close');
  assert.notEqual(s.launch.launcher.openedAs(id).outcome, 'closed', 'the window going away is the close, still under way');
  finish();
  const out = await closing;
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(s.launch.launcher.openedAs(id).outcome, 'closed');
  await s.launch.launcher.flush();
  const kept = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'launches.json'), 'utf8'));
  const record = (Array.isArray(kept) ? kept : kept.records ?? kept.launches ?? Object.values(kept).flat()).find((r) => r?.targetStudioId === id);
  assert.equal(record.message, 'test copy closed: its run was cancelled by the session that started it');
  assert.ok(!s.activity.list().some((e) => e.kind === 'event' && /left the Studio list \(crashed or closed by hand\)/.test(e.message ?? '')), 'not logged as crashed or closed by hand');
  assert.deepEqual(s.tc.copies.list(), []);
});

test('TEST_COPIES_KEEP_RUNNING_UNLISTED: a machine that cannot list its processes keeps the copy, to be asked again', async () => {
  const s = await setup(CAP(1));
  const a = await s.open({ project: 'harbor' });
  const id = a.opened.target_studio_id;
  const host = s.hosts.get('agent');
  host.listStudioProcesses = async () => { throw new Error('the app is reconnecting'); };
  s.tc.copies.windowGone(id);
  for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
  assert.deepEqual(s.tc.copies.list().map((c) => c.target), [id]);
  assert.ok(s.activity.list().some((e) => e.kind === 'event' && /cannot list its Studio processes now: kept as the gateway's copy/.test(e.message)));
});

test('G11: a copy of an old place_file is not pruned at once, and a hub copy still open keeps its file', async () => {
  const { TEST_COPIES_KEEP_ON_HUB } = await import('../src/constants/testCopies.js');
  const s = await setup();
  const copyDir = path.join(s.dataDir, 'places', 'copies');
  fs.mkdirSync(copyDir, { recursive: true });
  const fresh = new Date(s.clock.now() - 60_000);
  for (let i = 0; i < TEST_COPIES_KEEP_ON_HUB + 2; i++) {
    const f = path.join(copyDir, `other-${i}-20261204-115900.v3.rbxl`);
    fs.writeFileSync(f, 'x');
    fs.utimesSync(f, fresh, fresh);
  }
  const src = path.join(s.dataDir, 'Old.rbxl');
  fs.writeFileSync(src, '<roblox place>');
  const old = new Date('2025-01-01T00:00:00Z');
  fs.utimesSync(src, old, old);
  const r = await s.open({ project: 'harbor', place_file: src, open: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(s.hosts.get('agent').files.has(r.file), 'delivered: the hub copy was still there to read');
  const kept = fs.readdirSync(copyDir);
  assert.equal(kept.length, TEST_COPIES_KEEP_ON_HUB + 1, 'pruned to the limit, plus the built copy the registry still lists');

  // A copy open on the hub keeps its file however many newer copies are made.
  const hub = await setup({ values: { machines: { win: { 'machines.mode': 'both' } } } });
  const open = await hub.open({ project: 'harbor', place_file: src });
  assert.equal(open.machine, 'win');
  const hubDir = path.join(hub.dataDir, 'places', 'copies');
  const later = new Date(hub.clock.now() + 60_000);
  for (let i = 0; i < TEST_COPIES_KEEP_ON_HUB + 2; i++) {
    const f = path.join(hubDir, `other-${i}-20261204-120100.v3.rbxl`);
    fs.writeFileSync(f, 'x');
    fs.utimesSync(f, later, later);
  }
  hub.clock.advance(120_000);
  await hub.open({ project: 'harbor', place_file: src, open: false });
  assert.ok(fs.existsSync(open.file), 'the open copy\'s file is never pruned');
});

test('N2: a machine whose sign-in check hangs does not hold a copy on another machine past TEST_COPIES_PICK_SIGN_IN_WAIT_MS (once, not per pick)', { timeout: 20_000 }, async () => {
  const { TEST_COPIES_PICK_SIGN_IN_WAIT_MS } = await import('../src/constants/testCopies.js');
  const s = await setup({
    machines: [{ id: 'win' }, { id: 'agent', os: 'mac', remote: true }, { id: 'slowmac', os: 'mac', remote: true }],
    values: { machines: { agent: { 'machines.mode': 'both' }, slowmac: { 'machines.mode': 'both' } } },
  });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const slow = s.hosts.get('slowmac');
  const scan = slow.scanSignIn.bind(slow);
  slow.scanSignIn = async () => { await gate; return scan(); };
  try {
    const t0 = Date.now();
    const results = await Promise.all([1, 2, 3].map((n) => s.open({ project: 'harbor', machine: 'agent', purpose: `run ${n}` })));
    const ms = Date.now() - t0;
    assert.deepEqual(results.map((r) => r.ok), [true, true, true], JSON.stringify(results.map((r) => r.error)));
    assert.ok(ms < TEST_COPIES_PICK_SIGN_IN_WAIT_MS * 2, `three picks took ${ms} ms: the hung check was waited out once`);
  } finally { release(); }
});

test("the user's Restart on a copy keeps its file and purpose (even with edits); Stop closes it at once and its file goes", async () => {
  const s = await setup();
  s.studios.add('win', { id: 'main', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  const r = await s.open({ project: 'harbor' }, { intent: 'Verify the edge cleanup fix' });
  const id = r.opened.target_studio_id;
  s.studios.get(id).undo = 'Move';
  const restarted = await s.launch.userActions.run(id, 'restart');
  assert.equal(restarted.ok, true, restarted.error);
  assert.equal(restarted.message, 'Restarting Verify the edge cleanup fix');
  const launches = s.hosts.get('agent').launches;
  assert.equal(launches.length, 2);
  assert.equal(launches[1].spec.file, r.file, 'the same file reopened');
  assert.ok(s.hosts.get('agent').files.has(r.file), 'the file is kept');
  assert.deepEqual(s.tc.copies.list().map((c) => c.purpose), ['Verify the edge cleanup fix']);

  const again = s.tc.copies.list()[0].target;
  const stopped = await s.launch.userActions.run(again, 'stop');
  assert.equal(stopped.ok, true, stopped.error);
  assert.equal(stopped.unsaved_work, 'test_copy');
  assert.deepEqual(s.tc.copies.list(), [], 'closed and gone from the list');
});

test("the user's Restart and Close on a copy in Play go at once (the user 2027-01-01): a run using it lets go first, and the reopened copy is no run's", async () => {
  /** @type {string[]} */
  const from = [];
  /** @type {*} */
  let s = null;
  s = await setup({ playtestHolder: () => ({ state: 'playing' }), fromRun: async (/** @type {string} */ id, /** @type {() => Promise<*>} */ work) => { from.push(id); s.tc.copies.leaveRun(id); return work(); } });
  await s.tc.copies.open({ project: 'harbor', purpose: 'Prove dash' }, { room: { run: 'run_abc' } });
  const id = s.tc.copies.list()[0].target;
  assert.equal(s.tc.copies.runOf(id), 'run_abc');
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 0, "counted in the run's slots");
  s.studios.get(id).mode = 'Play';
  const restarted = await s.launch.userActions.run(id, 'restart');
  assert.equal(restarted.ok, true, restarted.error);
  for (let i = 0; i < 20 && s.tc.copies.list()[0]?.state !== 'open'; i += 1) await s.clock.sleep(1000);
  const [copy] = s.tc.copies.list();
  assert.deepEqual([copy.purpose, copy.run], ['Prove dash', undefined]);
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 1, "a copy like any other now");
  s.studios.get(copy.target).mode = 'Play';
  const closed = await s.launch.userActions.close(copy.target);
  assert.equal(closed.closed, true, JSON.stringify(closed));
  assert.deepEqual(from, [id, copy.target]);
  assert.deepEqual(s.tc.copies.list(), []);
});

test("the user's Restart on a copy that does not answer reopens it, found by its file when its Studio runs under another pid; it keeps its purpose and slot while the launch waits its turn", async () => {
  /** @type {{state: string}|null} */
  let holder = null;
  const s = await setup({ playtestHolder: () => holder });
  const r = await s.open({ project: 'harbor' }, { intent: 'Verify the edge cleanup fix' });
  const id = r.opened.target_studio_id;
  const host = s.hosts.get('agent');
  // An agent's turn is still held there as it hangs, and its Studio had relaunched itself: the recorded pid is gone.
  holder = { state: 'playing' };
  s.studios.get(id).answers = false;
  host.processes.clear();
  const pid = host.addProcess({ file: r.file }, 5);
  /** @type {*[]} */
  const seen = [];
  const launch = host.launch.bind(host);
  host.launch = async (/** @type {*[]} */ ...a) => {
    // Devices polls the list, and the old window leaves it, before the new launch has a record.
    seen.push(s.tc.copies.list().map((c) => [c.purpose, c.state]), s.tc.copies.openCount('agent'));
    return launch(...a);
  };
  const stopStudio = host.stopStudio.bind(host);
  host.stopStudio = async (/** @type {*[]} */ ...a) => {
    await stopStudio(...a);
    s.studios.remove(id);
    s.tc.copies.windowGone(id);
    for (let i = 0; i < 5; i += 1) await new Promise((ok) => setImmediate(ok));
  };
  const done = await s.launch.userActions.run(id, 'restart');
  assert.equal(done.ok, true, done.error);
  assert.deepEqual(host.stops.map((x) => x.pid), [pid]);
  assert.deepEqual(seen, [[['Verify the edge cleanup fix', 'starting']], 1]);
  for (let i = 0; i < 20 && s.tc.copies.list()[0]?.state !== 'open'; i += 1) await s.clock.sleep(1000);
  const [copy] = s.tc.copies.list();
  assert.deepEqual([copy.purpose, copy.state], ['Verify the edge cleanup fix', 'open']);
  assert.notEqual(copy.target, id);
  assert.equal(host.launches.at(-1).spec.file, r.file);
  assert.equal(s.tc.copies.openCount('agent'), 1);
});

test('a copy built with open: false stays a test copy with its purpose for as long as its file is kept (no shorter window), and leaves with the file', async () => {
  const s = await setup();
  const r = await s.open({ project: 'harbor', open: false, purpose: 'download check' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(s.tc.copies.list({ built: true }).map((c) => [c.purpose, c.state]), [['download check', 'built']]);
  assert.deepEqual(s.tc.copies.list(), [], 'never on the list or Devices as a test copy');
  assert.equal(s.tc.copies.openCount(r.machine), 0, 'holds no slot');
  // An hour later, open_place on its file still opens it as that test copy.
  s.clock.advance(60 * 60 * 1000);
  const opened = await s.launch.launcher.open({ machine: r.machine, file: r.file }, { testCopy: true });
  assert.equal(opened.status, 'connected', JSON.stringify(opened));
  assert.deepEqual(s.tc.copies.list().map((c) => [c.purpose, c.state]), [['download check', 'open']]);
  // One never opened leaves when the machine's copy folder clears its file.
  const left = await s.open({ project: 'harbor', open: false, purpose: 'left built' });
  s.clock.advance(TEST_COPIES_MACHINE_FOLDER_PURGE_DAYS * 24 * 60 * 60 * 1000 - 60 * 1000);
  assert.equal(s.tc.copies.list({ built: true }).some((c) => c.file === left.file), true, 'its file may still be there');
  s.clock.advance(2 * 60 * 1000);
  assert.equal(s.tc.copies.list({ built: true }).some((c) => c.file === left.file), false, 'gone with its file');
});

test('TEST_COPIES_OPEN_FAILED_PLAIN: a copy that failed to open says so plainly and never points at another window', async () => {
  const s = await setup();
  const message = "Hollow Game on 'agent' never connected to Studio MCP (not listed in MCP 180 s).";
  s.launch.launcher.open = async (spec) => ({ ok: false, status: 'failed', machine: spec.machine, closed: true, message });
  const r = await s.open({ project: 'harbor' });
  assert.equal(r.ok, false);
  assert.equal(r.error, message);
  assert.equal(r.opened.status, 'failed');
  assert.match(r.next, /^The test copy failed to open on agent, so there is no copy to playtest in\. Do not use another window \(not the user's own Studios, not one on its Start Page\)/);
});

test("a copy's game comes from its record, else from its file's project name, so it is never an Unidentified Studio", async () => {
  const s = await setup();
  const r = await s.open({ project: 'harbor', purpose: 'check names' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const target = r.opened.target_studio_id;
  assert.deepEqual([s.tc.copies.testCopyOf(target).project, s.tc.copies.testCopyOf(target).placeId], ['Hollow Game', String(PLACE)]);
  // No record of it (an older gateway's copy, or one forgotten): the file's name still names its game.
  const fresh = createTestCopies({ ...s, dataDir: fs.mkdtempSync(path.join(s.dataDir, 'fresh-')), now: s.clock.now, deps: { launch: s.launch, projects: { find: () => ({ error: 'x' }), list: () => [{ id: 'harbor', name: 'Hollow Game' }, { id: 'h2', name: 'Hollow' }] } } });
  assert.deepEqual([fresh.copies.testCopyOf(target).project, fresh.copies.testCopyOf(target).placeId], ['Hollow Game', null], 'the longest project name the file starts with');
});

test('TEST_COPIES_FLAG_UNPLAYED: a copy used but closed without Play or run_playtest is written to Activity; a played one, or one never used, is not', async () => {
  const s = await setup();
  s.studios.add('win', { id: 'main', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  const flags = () => s.activity.list().filter((e) => e.kind === 'decision' && e.constant === 'testCopies.TEST_COPIES_FLAG_UNPLAYED');
  const copy = async (intent) => {
    const r = await s.open({ project: 'harbor' }, { intent });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r.opened.target_studio_id;
  };
  // 2026-12-06: a copy opened to capture a reference place, only read and captured.
  const looked = await copy('Pyramid reference captures');
  s.tc.copies.touch(looked, 'execute_luau', { code: 'return 1' });
  s.tc.copies.touch(looked, 'screen_capture', {});
  assert.equal((await s.tc.copies.closeCopy(looked, 'close_studio')).ok, true);
  assert.equal(flags().length, 1);
  assert.equal(flags()[0].studio, looked);
  assert.match(flags()[0].summary, /^Test copy "Pyramid reference captures" was used without a playtest/);

  const played = await copy('Verify the door opens');
  s.tc.copies.touch(played, 'execute_luau', {});
  s.tc.copies.touch(played, 'start_stop_play', { is_start: true });
  await s.tc.copies.closeCopy(played, 'close_studio');
  const scripted = await copy('Release check');
  s.tc.copies.notePlaytest(scripted);
  s.tc.copies.touch(scripted, 'execute_luau', {});
  await s.tc.copies.closeCopy(scripted, 'run_playtest');
  const unused = await copy('Opened by mistake');
  s.tc.copies.touch(unused, 'close_studio', {});
  await s.tc.copies.closeCopy(unused, 'close_studio');
  assert.equal(flags().length, 1, 'Play, run_playtest, or no use at all: nothing to say');
});

test('a copy Studio reopened by itself in a window of its own is that test copy: close_studio closes it, found by its log when its command line names no file (STUDIO_LAUNCH_ADOPT_REOPENED_COPIES, agent:8b08fc0a 2026-12-06)', async () => {
  const s = await setup();
  s.studios.add('win', { id: 'main', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  const r = await s.open({ project: 'harbor', purpose: 'two-client run' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const host = s.hosts.get('agent');
  const name = r.file.split('/').pop();
  // The relaunch hangs: the copy's window and process go, and Studio reopens the file read-only in a window of its own,
  // from a process whose command line names no file.
  const original = r.opened.target_studio_id;
  host.processes.delete(s.launch.launcher.openedAs(original).pid);
  s.studios.remove(original);
  const pid = host.addProcess({}, 5);
  host.logPlaces.push({ pid, log: 'studio.log', placeId: null, file: r.file });
  s.studios.add('agent', { id: 'reopened', name: `${name} [Read Only]` });
  const opened = s.launch.launcher.openedAs('agent:reopened');
  assert.equal(opened.reopened, true);
  assert.equal(opened.testCopy, true);
  assert.equal(opened.launched, true);
  assert.equal(opened.pid, null, 'not the launch\'s own process');
  const closed = await s.close('agent:reopened');
  assert.equal(closed.closed, true, JSON.stringify(closed));
  assert.equal(closed.pid, pid);
  assert.equal(host.processes.has(pid), false);

  // A window on a copy-like file no gateway launch opened stays the user's.
  s.studios.add('agent', { id: 'other', name: 'hollow-game-20250101-000000.v3.rbxl' });
  assert.equal(s.launch.launcher.openedAs('agent:other'), null);
  const refused = await s.close('agent:other');
  assert.equal(refused.reason, 'not_opened_by_gateway');
});

test('place files are never read, written, copied or hashed whole on the gateway thread (a 28 MB place took 15-60 ms each, a burst of copies froze the app, 2026-12-06)', () => {
  const source = fs.readFileSync(new URL('../src/features/testCopies/copies.js', import.meta.url), 'utf8');
  for (const call of ['copyFileSync(', 'writeFileSync(`${file}', 'readFileSync(copy.file', 'readFileSync(file)', 'rmSync(']) assert.ok(!source.includes(call), call);
  assert.match(source, /fs\.createReadStream\(file\)/, 'the hash is streamed');
});

test("one cap for every copy (Test copies at once, Alex 2026-12-07): a 2-player run_playtest copy holds room for its server and player from the moment it is picked, until reserve(target, 0); openCount others leaves run_playtest's own out", async () => {
  const s = await setup(CAP(3));
  // An agent's copy is open: a 2-player copy (3 Studios) does not fit beside it.
  const mine = await s.open({ project: 'harbor', purpose: 'agent copy' });
  assert.equal(mine.ok, true, JSON.stringify(mine));
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 1);
  const squeezed = await s.tc.copies.open({ project: 'harbor', purpose: 'duel' }, { room: { weight: 3, waitMs: 1000 } });
  assert.equal(squeezed.ok, false);
  assert.match(squeezed.error, /'agent': 1 of 3 in use \(1 open\)/);
  assert.equal(s.hosts.get('agent').launches.length, 1, 'never launched');
  await s.close(mine.opened.target_studio_id);
  // Alone, it fits; its server and player keep their room before they start.
  const duel = await s.tc.copies.open({ project: 'harbor', purpose: 'duel' }, { room: { weight: 3, waitMs: 1000 } });
  assert.equal(duel.ok, true, JSON.stringify(duel));
  const target = duel.opened.target_studio_id;
  assert.equal(s.tc.copies.openCount('agent'), 1);
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 0, "run_playtest's own copy is counted in its slots, not here");
  const late = await s.tc.copies.open({ project: 'harbor', purpose: 'agent copy 2' });
  assert.equal(late.ok, false);
  assert.match(late.error, /'agent': 3 of 3 in use \(1 open, 2 more for a multiplayer test's server and players\)/);
  // The test is done: the copy goes on with one Studio, and an agent's copy fits.
  s.tc.copies.reserve(target, 0);
  const fits = await s.open({ project: 'harbor', purpose: 'agent copy 3' });
  assert.equal(fits.ok, true, JSON.stringify(fits));
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 1);
});

test('testCopies.saveSyncHolder (2026-12-07: no special rules for one machine): the Studio holding the sync is saved before a copy on any machine, as the hub\'s are; off leaves it alone', async () => {
  const s = await setup({ deps: { syncHolder: (id) => (id === 'harbor' ? 'agent:own' : null) } });
  s.studios.add('agent', { id: 'own', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  const r = await s.open({ project: 'harbor' }, { intent: 'Check the synced code on the Mac' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(s.studios.saved, ['agent:own'], 'on by default: saved wherever it is');

  const off = await setup({ deps: { syncHolder: (id) => (id === 'harbor' ? 'agent:own' : null) }, values: { ...AGENT_ALLOWED, global: { ...AGENT_ALLOWED.global, 'testCopies.saveSyncHolder': false } } });
  off.studios.add('agent', { id: 'own', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  assert.equal((await off.open({ project: 'harbor' }, { intent: 'Check the synced code on the Mac' })).ok, true);
  assert.deepEqual(off.studios.saved, [], 'off: left alone');
});

// ------------------------------------------------------------ the pre-copy save (Gateway 10x plan B2)

/** A pipeline log that keeps its lines. */
const keptLog = () => { const lines = []; return { lines, file: null, flush: async () => {}, record: (kind, fields) => lines.push({ kind, ...fields }) }; };

test('hub_save tells "no hub Studio of this place is open" from "the save failed"; only a failed save warns, and the copy is made either way', async () => {
  const s = await setup();
  const none = await s.open({ project: 'harbor', open: false });
  assert.equal(none.hub_save.status, 'none_open');
  assert.deepEqual(none.hub_save.windows, []);
  assert.equal(none.warning, undefined, 'nothing to save is no warning');
  s.studios.add('win', { id: 'main', name: 'Hollow Game (placeId: 555)', placeId: PLACE, saveStatus: 'Failed' });
  const failed = await s.open({ project: 'harbor' });
  assert.equal(failed.ok, true, 'the copy still runs');
  assert.equal(failed.opened.status, 'connected');
  assert.equal(failed.hub_save.status, 'failed');
  assert.deepEqual(failed.hub_save.windows.map((w) => [w.target_studio_id, w.status, w.reason]), [['win:main', 'Failed', 'save failed']]);
  assert.match(failed.warning, /could not be saved first/);
  assert.ok(s.decisions().some((d) => d.constant === 'testCopies.TEST_COPIES_SAVE_HUB_STUDIOS_FIRST' && /win:main Failed \(save failed\)/.test(d.summary)), 'the Decision names the window and the reason');
});

test('TEST_COPIES_HUB_SAVE_PROBE_FIRST: a hub Studio that does not answer a quick check is skipped at once, never waited on; the copy warns', async () => {
  const s = await setup();
  s.studios.add('win', { id: 'dead', name: 'Hollow Game (placeId: 555)', placeId: PLACE, answers: false });
  s.studios.add('win', { id: 'live', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  const t0 = s.clock.now();
  const r = await s.tc.copies.saveFirst('harbor');
  assert.equal(s.clock.now() - t0, 0, 'no wait for the save timeout');
  assert.equal(r.status, 'failed');
  const dead = r.windows.find((w) => w.target_studio_id === 'win:dead');
  assert.equal(dead.status, 'NotAnswering');
  assert.match(dead.reason, /did not answer a quick check/);
  assert.deepEqual(s.studios.saved, ['win:live'], 'no save was sent to the one that did not answer');
});

test('saves to one Studio run in order (a queued one is shared), different Studios save at once; testCopies.hubSaveTimeoutSeconds is each save\'s limit', async () => {
  const s = await setup({ values: { ...AGENT_ALLOWED, global: { 'testCopies.hubSaveTimeoutSeconds': 7 } } });
  s.studios.add('win', { id: 'a', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  s.studios.add('win', { id: 'b', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  /** @type {{id: string, timeoutMs: number, done: () => void}[]} */
  const running = [];
  const log = [];
  s.studios.save = (id, o) => new Promise((resolve) => {
    log.push(`start ${id}`);
    running.push({ id, timeoutMs: o?.timeoutMs, done: () => { log.push(`end ${id}`); resolve({ status: 'Saved' }); } });
  });
  const tick = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); };
  const first = s.tc.copies.saveFirst('harbor');
  await tick();
  assert.deepEqual(log.sort(), ['start win:a', 'start win:b'], 'both Studios save at once');
  assert.deepEqual(running.map((r) => r.timeoutMs), [7000, 7000]);
  // Two more saves asked while the first ones run: they queue behind them, and share one save per Studio.
  const second = s.tc.copies.saveFirst('harbor');
  const third = s.tc.copies.saveFirst('harbor');
  await tick();
  assert.equal(log.length, 2, 'nothing starts on a Studio while its save runs');
  for (const r of running.splice(0)) r.done();
  const one = await first;
  assert.equal(one.status, 'saved');
  await tick();
  assert.deepEqual(log.slice(2).sort(), ['end win:a', 'end win:b', 'start win:a', 'start win:b'].slice(0, 4).sort(), 'the queued saves start once the first ones end');
  assert.equal(running.length, 2, 'the second and third requests share one save per Studio');
  for (const r of running.splice(0)) r.done();
  const [two, three] = await Promise.all([second, third]);
  assert.equal(two.status, 'saved');
  assert.deepEqual(two.windows, three.windows, 'the same saves');
});

test('callCtx.saved: a save made earlier (run_playtest, while its run waited in line) is used as is, never repeated', async () => {
  const s = await setup();
  s.studios.add('win', { id: 'main', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  const early = await s.tc.copies.saveFirst('harbor');
  assert.deepEqual(s.studios.saved, ['win:main']);
  const r = await s.tc.copies.open({ project: 'harbor' }, { saved: Promise.resolve(early), room: {} });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(s.studios.saved, ['win:main'], 'not saved again');
  assert.equal(r.hub_save.status, 'saved');
});

test('Blender jobs and copies share the slots in one line: a job that waits for two is not passed by copies taking each one as it frees', async () => {
  const s = await setup(CAP(3));
  const first = await s.open({ project: 'harbor' });
  const second = await s.open({ project: 'harbor' });
  const job = (/** @type {string} */ id) => {
    /** @type {{waits: string[], room: *, done: Promise<void>}} */
    const o = { waits: [], room: null, done: Promise.resolve() };
    o.done = s.tc.copies.claimBlender({ id, asked: null, purpose: id, machines: () => ({ candidates: ['agent'] }), weight: () => 2, onWait: (why) => o.waits.push(why) }).then((r) => { o.room = r; });
    return o;
  };
  const real = () => new Promise((r) => { setImmediate(r); });
  const bake = job('bake');
  for (const by = Date.now() + 60_000; !bake.waits.length && Date.now() < by;) await real();
  assert.equal(bake.room, null, 'one slot is not enough');
  // One slot is free, but it is kept for the job ahead.
  /** @type {*} */
  let third = null;
  const opening = s.tc.copies.open({ project: 'harbor' }, { room: { waitMs: Infinity } }).then((r) => { third = r; });
  for (let i = 0; i < 200; i++) await real();
  assert.equal(third, null, 'the copy waits behind the job');
  assert.equal(s.tc.copies.openCount('agent'), 2);
  await s.close(second.opened.target_studio_id);
  for (const by = Date.now() + 60_000; !bake.room && Date.now() < by;) await real();
  assert.deepEqual([bake.room?.machine, bake.room?.slots, s.tc.copies.blenderSlots('agent')], ['agent', 2, 2]);
  for (let i = 0; i < 200; i++) await real();
  assert.equal(third, null, 'three of three are in use');
  bake.room.release();
  bake.room.release();
  await opening;
  assert.equal(third?.ok, true, JSON.stringify(third));
  assert.equal(s.tc.copies.blenderSlots('agent'), 0);
  assert.equal(first.ok, true);
});

test('open_test_copy saves before it waits for room: a full machine holds no save, and the save holds no room', async () => {
  const s = await setup(CAP(1));
  s.studios.add('win', { id: 'main', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  const holder = s.hosts.get('agent').addProcess({ file: '/Users/tester/.rag/places/other-20261204-110000.v3.rbxl' }, 60);
  const t = await s.open({ project: 'harbor' });
  assert.equal(t.status, 'queued');
  assert.deepEqual(s.studios.saved, ['win:main'], 'saved while it waited for room');
  const list = s.activity.list();
  const savedAt = list.findIndex((e) => e.type === 'test-copy' && /saved place 555 before a test copy/.test(e.message));
  const heldAt = list.findIndex((e) => e.kind === 'decision' && e.rule === 'testCopies.maxPerMachine' && e.action === 'hold');
  assert.ok(savedAt >= 0 && savedAt < heldAt, 'the save came before the wait for room');
  s.hosts.get('agent').stopStudio(holder);
  const got = await collect(s, t.ticket);
  assert.equal(got.opened.status, 'connected', JSON.stringify(got));
  assert.deepEqual(s.studios.saved, ['win:main'], 'not saved again once room came');
});

test('the pipeline log: each window\'s save and a summary, the download\'s location and sha256, the slot\'s opening time, and a hand-opened copy\'s hold when it closes', async () => {
  const pipelineLog = keptLog();
  const s = await setup({ deps: { pipelineLog } });
  s.studios.add('win', { id: 'main', name: 'Hollow Game (placeId: 555)', placeId: PLACE, saveStatus: 'Failed' });
  const r = await s.open({ project: 'harbor' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const saves = pipelineLog.lines.filter((l) => l.kind === 'hub-save');
  assert.deepEqual(saves.map((l) => [l.target_studio_id ?? 'summary', l.status, l.reason ?? null]), [['win:main', 'Failed', 'save failed'], ['summary', 'failed', null]]);
  const [dl] = pipelineLog.lines.filter((l) => l.kind === 'download');
  assert.equal(dl.placeId, PLACE);
  assert.equal(dl.location_key, 'cdn.test/place/555');
  assert.equal(dl.sha256, createHash('sha256').update('<roblox place 555 bytes>').digest('hex'));
  assert.equal(dl.sha256, r.snapshot.sha256, 'the same bytes as the copy');
  assert.match(dl.location_sha, /^[0-9a-f]{64}$/);
  const opening = pipelineLog.lines.find((l) => l.kind === 'slot' && l.holder === 'opening');
  assert.deepEqual([opening.machine, opening.scripted, opening.status], ['agent', false, 'connected']);
  s.clock.advance(90_000);
  await s.close(r.opened.target_studio_id);
  const hand = pipelineLog.lines.find((l) => l.kind === 'slot' && l.holder === 'hand');
  assert.equal(hand.target_studio_id, r.opened.target_studio_id);
  assert.equal(hand.open_seconds, 90);
});

test('Room.beforeLaunch is awaited after the copy is built and delivered, right before its launch; a copy that fails before its launch never calls it', async () => {
  const s = await setup();
  const seen = [];
  const r = await s.tc.copies.open({ project: 'harbor' }, { room: { beforeLaunch: async () => { seen.push({ launches: s.hosts.get('agent').launches.length, files: s.hosts.get('agent').files.size }); }, onLaunched: () => seen.push('launched') } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(seen, [{ launches: 0, files: 1 }, 'launched'], 'delivered, not launched yet; then launched');
  const broken = await setup({ roblox: { keyWorks: false, cookieWorks: false } });
  let called = false;
  const failed = await broken.tc.copies.open({ project: 'harbor' }, { room: { beforeLaunch: async () => { called = true; } } });
  assert.equal(failed.ok, false);
  assert.equal(called, false);
});

test("a failed open_test_copy says whose fault it is: a cut link the gateway's, a wrong project the caller's", async () => {
  const s = await setup();
  const host = s.hosts.get('agent');
  host.writePlace = async () => { throw new NotConnected("the device link to 'agent' closed (went away)"); };
  const cut = await s.open({ project: 'harbor' });
  assert.deepEqual([cut.ok, cut.stage, cut.fault], [false, 'deliver', 'gateway']);
  assert.equal((await s.open({ project: 'nope' })).fault, 'yours');
  assert.equal((await s.open({ ticket: 'nope' })).fault, 'yours');
});

const OFF_LIMITS = 'playtests.placesAgentsCantPlaytest';
const banned = (...ids) => ({ ...AGENT_ALLOWED, global: { [OFF_LIMITS]: ids } });

test("Places agents can't playtest: no copy of a listed place, whatever way it is asked for, and nothing is saved, downloaded or opened", async () => {
  const s = await setup();
  s.rules.useValues(banned('555'));
  s.studios.add('win', { id: 'main', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  const file = path.join(s.dataDir, 'Some piece.rbxl');
  fs.writeFileSync(file, 'x');
  for (const args of [{}, { place_id: 555 }, { place_file: file }, { open: false }, { machine: 'agent' }]) {
    const r = await s.open({ project: 'harbor', ...args }, { intent: 'Look at the map only' });
    assert.equal(r.ok, false, JSON.stringify(args));
    assert.ok(r.error.startsWith("Place 555 is on the Places agents can't playtest list in Settings: it is off limits for playtests and test copies on every machine, copies opened only to look included. Test the piece by itself instead: put it in a test copy of another place of the game."), r.error);
    assert.equal(r.ticket, undefined);
  }
  assert.deepEqual([s.studios.saved, s.roblox.calls.length, s.hosts.get('agent').launches.length, s.tc.copies.list().length], [[], 0, 0, 0]);
  assert.equal(s.decisions().filter((d) => d.rule === OFF_LIMITS && d.action === 'refuse').length, 5);
  s.rules.useValues(banned('777'));
  assert.equal((await s.open({ project: 'harbor' })).ok, true, 'another place on the list holds nothing here');
});

test("Places agents can't playtest: a place listed while copies wait in line gets none of them, and its open copy is left alone", async () => {
  const cap = { machines: { agent: { 'machines.mode': 'both', 'testCopies.maxPerMachine': 1 } } };
  const s = await setup({ values: cap });
  const host = s.hosts.get('agent');
  const open = await s.open({ project: 'harbor', purpose: 'already open' });
  assert.equal(open.opened.status, 'connected', JSON.stringify(open));
  // One waits as an agent's ticket, one as a run's copy with two players.
  const ticket = await s.open({ project: 'harbor', purpose: 'agent' });
  assert.equal(ticket.status, 'queued');
  const run = s.tc.copies.open({ project: 'harbor', purpose: 'run' }, { room: { waitMs: Infinity, weight: 3 } });
  await s.clock.sleep(1_000);
  assert.equal(s.tc.copies.waitingForRoom(), 2);
  s.rules.useValues({ ...cap, global: { [OFF_LIMITS]: ['555'] } });
  for (const r of [await run, await collect(s, ticket.ticket)]) {
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.match(r.error, /^Place 555 is on the Places agents can't playtest list/);
  }
  assert.equal(s.tc.copies.waitingForRoom(), 0);
  assert.equal(host.launches.length, 1, 'nothing else was opened');
  assert.deepEqual(s.tc.copies.list().map((c) => [c.purpose, c.state]), [['already open', 'open']]);
});

test("Places agents can't playtest: a place listed while a run's copy waits for its launch turn is not opened, and its room is free again", async () => {
  const s = await setup();
  const r = await s.tc.copies.open({ project: 'harbor', purpose: 'run' }, { room: { waitMs: Infinity, beforeLaunch: async () => { s.rules.useValues(banned('555')); } } });
  assert.match(r.error, /^Place 555 is on the Places agents can't playtest list/);
  assert.equal(s.hosts.get('agent').launches.length, 0);
  assert.equal(s.tc.copies.openCount('agent'), 0);
});

test("Places agents can't playtest: a listed place's own file is refused without a project too, any other file opens", async () => {
  const s = await setup();
  s.rules.useValues(banned('555'));
  const [listed, other] = ['Place 555.rbxl', 'Some piece.rbxl'].map((name) => { const file = path.join(s.dataDir, name); fs.writeFileSync(file, 'x'); return file; });
  const r = await s.open({ place_file: listed });
  assert.match(r.error, /^Place 555 is on the Places agents can't playtest list/);
  assert.equal(s.hosts.get('agent').launches.length, 0);
  assert.equal((await s.open({ place_file: other })).ok, true);
});

test("Places agents can't playtest: which place a copy would be of", () => {
  const map = { placeIds: [10] }; const game = { placeIds: [10, 20] }; const none = { placeIds: [] };
  assert.equal(bannedPlace(map, {}, []), null);
  assert.equal(bannedPlace(map, {}, ['10']), 10);
  assert.equal(bannedPlace(map, { place_file: '/x/house.rbxl' }, ['10']), 10, 'any file under a project that has only that place');
  assert.equal(bannedPlace(game, { place_id: 10 }, ['10']), 10);
  assert.equal(bannedPlace(game, { place_id: 20 }, ['10']), null);
  assert.equal(bannedPlace(game, { place_file: 'C:\\Places\\10.rbxl' }, ['10']), 10, 'a file named for it');
  assert.equal(bannedPlace(game, { place_file: '/x/place 20.rbxl' }, ['10']), null);
  assert.equal(bannedPlace(none, { place_file: '/x/place_10.rbxlx' }, ['10']), 10);
  assert.equal(bannedPlace(none, {}, ['10']), null);
});
