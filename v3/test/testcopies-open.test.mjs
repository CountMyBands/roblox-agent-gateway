// open_test_copy (src/features/testCopies): save the hub's Studios first,
// download the place with the account (a fake Roblox here), name the file
// uniquely, deliver it, open it through open_place on a machine
// playtestPick.js chose, and record its purpose for the Devices map.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { createFeature as createSignIn } from '../src/features/signIn/index.js';
import { createFeature as createTestCopies } from '../src/features/testCopies/index.js';
import { parseProjectJson } from '../src/features/testCopies/project.js';
import { isTestCopyFile } from '../src/machines/placeHost.js';

const PLACE = 555;
const AGENT_ALLOWED = { machines: { agent: { 'playtests.allowed': true } } };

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
  const repo = fs.mkdtempSync(path.join(w.dataDir, 'repo-'));
  fs.writeFileSync(path.join(repo, 'default.project.jsonc'), '{\n  // the game\n  "name": "Hollow Game",\n  "servePlaceIds": [555,],\n}\n');
  const projects = { find: (p) => (p === 'harbor' ? { project: { id: 'harbor', name: 'Hollow Game', projectPath: path.join(repo, 'default.project.jsonc') } } : { error: `No Rojo project '${p}'.` }) };
  const roblox = fakeRoblox(o.roblox);
  const signIn = createSignIn({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost } });
  const launch = createLaunch({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, studios: w.studios, signIn: signIn.watch, sleep: w.clock.sleep, findUniverse: async (id) => id } });
  const tc = createTestCopies({
    ...w, now: w.clock.now,
    deps: { launch, signIn: signIn.watch, projects, sleep: w.clock.sleep, fetch: roblox.fetch, credentials: () => ({ apiKey: 'KEY', cookie: 'COOKIE' }), gitState: async () => ({ commit: 'abc123', branch: 'main', uncommittedFiles: 0 }), ...o.deps },
  });
  const open = async (args, callCtx) => (await tc.tools[0].handler(args, callCtx)).structuredContent;
  const close = async (id) => (await launch.tools.find((t) => t.name === 'close_studio').handler({ target_studio_id: id })).structuredContent;
  return { ...w, launch, tc, open, close, roblox };
}

test('a copy is saved, downloaded, delivered to the playtest machine, opened there, and named by its purpose', async () => {
  const s = await setup();
  s.studios.add('win', { id: 'main', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  const r = await s.open({ project: 'harbor' }, { intent: 'Verify the edge cleanup fix' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.machine, 'agent');
  assert.deepEqual(s.studios.saved, ['win:main'], 'the hub Studio of that place was saved first');
  assert.deepEqual(r.saved, [{ target_studio_id: 'win:main', status: 'Saved' }]);
  assert.equal(r.snapshot.place_id, PLACE);
  assert.equal(r.snapshot.downloaded, true);
  assert.equal(r.snapshot.via, 'Open Cloud key');
  assert.equal(s.roblox.calls[0].headers['x-api-key'], 'KEY');
  assert.match(r.file, /^\/Users\/tester\/\.rag\/places\/hollow-game-\d{8}-\d{6}\.rbxl$/);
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

test('copies made in the same second get distinct files; a fresh download is reused within the window unless a save happened', async () => {
  const s = await setup();
  const a = await s.open({ project: 'harbor', open: false });
  const b = await s.open({ project: 'harbor', open: false });
  assert.notEqual(a.file, b.file);
  assert.match(b.file, /hollow-game-2-\d{8}-\d{6}\.rbxl$/);
  assert.equal(b.snapshot.downloaded, false, 'reused the download from moments ago');
  s.studios.add('win', { id: 'main', name: 'Hollow Game (placeId: 555)', placeId: PLACE });
  const c = await s.open({ project: 'harbor', open: false });
  assert.equal(c.snapshot.downloaded, true, 'a new save makes the earlier download stale');
  assert.match(c.next, /Open it with open_place/);
});

test('the hub Studio is always saved first (TEST_COPIES_SAVE_HUB_STUDIOS_FIRST), and a failed save warns', async () => {
  const s = await setup();
  s.studios.add('win', { id: 'main', name: 'Hollow Game (placeId: 555)', placeId: PLACE, saveStatus: 'Failed' });
  const w = await s.open({ project: 'harbor', open: false });
  assert.match(w.warning, /could not be saved first.*fixed in code: testCopies\.TEST_COPIES_SAVE_HUB_STUDIOS_FIRST/);
});

test('the download falls back to the cookie when the key is refused (ACCOUNTS_COOKIE_ALLOWED)', async () => {
  const s = await setup({ roblox: { keyWorks: false } });
  const r = await s.open({ project: 'harbor', open: false });
  assert.equal(r.snapshot.via, 'cookie');
});

test('a place file on the hub is copied without downloading; the place comes from the project or place_id', async () => {
  const s = await setup();
  const src = path.join(s.dataDir, 'Saved.rbxlx');
  fs.writeFileSync(src, '<roblox xml place>');
  const r = await s.open({ project: 'harbor', place_file: src, open: false });
  assert.equal(r.ok, true);
  assert.deepEqual(r.snapshot, { file: src });
  assert.match(r.file, /\.rbxlx$/, 'an XML place keeps its extension');
  assert.equal(s.roblox.calls.length, 0);
  assert.match((await s.open({ project: 'harbor', place_file: 'C:\\nope\\x.rbxl' })).error, /There is no file at/);
  assert.match((await s.open({ project: 'harbor', place_file: src.replace('.rbxlx', '.txt') })).error, /must be a \.rbxl or \.rbxlx file/);
  assert.match((await s.open({ project: 'nope' })).error, /No Rojo project 'nope'/);
  assert.match((await s.open({ project: 'harbor', merge_repo: true })).error, /merge_repo is turned off/);
  const id = await s.open({ project: 'harbor', place_id: 777, open: false });
  assert.equal(id.snapshot.place_id, 777);
  assert.deepEqual(parseProjectJson('{"a": "// not a comment", /* c */ "b": [1,],}'), { a: '// not a comment', b: [1] });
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

  const full = await setup({ values: { machines: { agent: { 'playtests.allowed': true, 'testCopies.maxPerMachine': 1 } } } });
  full.hosts.get('agent').addProcess({ file: '/Users/tester/.rag/places/other-20261204-110000.rbxl' }, 60);
  const t0 = full.clock.now();
  const r = await full.open({ project: 'harbor' });
  assert.equal(r.ok, false);
  assert.match(r.error, /'agent' already has 1 test copies open, its limit, and none closed in the 60s this call waited\. .*call open_test_copy again/);
  assert.equal(full.clock.now() - t0, 60_000, 'waited TEST_COPIES_ROOM_WAIT_MS for room first');
  assert.equal(full.roblox.calls.length, 0, 'nothing downloaded');
  assert.equal(full.hosts.get('agent').launches.length, 0);
});

const CAP = (n) => ({ values: { machines: { agent: { 'playtests.allowed': true, 'testCopies.maxPerMachine': n } } } });

test('a full machine holds the copy until one closes, then opens it, with the wait taken off the connect wait', async () => {
  const s = await setup(CAP(1));
  const host = s.hosts.get('agent');
  const other = host.addProcess({ file: '/Users/tester/.rag/places/other-20261204-110000.rbxl' }, 60);
  void s.clock.sleep(12_000).then(() => host.stopStudio(other));
  const t0 = s.clock.now();
  const r = await s.open({ project: 'harbor' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.opened.status, 'connected');
  assert.equal(host.launches[0].at - t0, 15_000, 'opened at the first poll after the other copy closed');
  const holds = s.activity.list().filter((e) => e.kind === 'decision' && e.rule === 'testCopies.maxPerMachine' && e.action === 'hold');
  assert.equal(holds.length, 1, 'one hold Decision, not one per poll');
  assert.match(holds[0].summary, /Holding a test copy up to 60s: 'agent' already has 1 test copies open/);
  assert.ok(s.activity.list().some((e) => e.type === 'test-copy' && /room for a test copy on 'agent' after waiting 15s/.test(e.message)));
});

test('copies being built or launched count against the limit, so agents asking together never overshoot it', async () => {
  const s = await setup(CAP(2));
  const results = await Promise.all([1, 2, 3].map((n) => s.open({ project: 'harbor', purpose: `run ${n}` })));
  assert.deepEqual(results.map((r) => r.ok), [true, true, false], JSON.stringify(results.map((r) => r.error ?? r.opened?.status)));
  assert.match(results[2].error, /'agent' already has 2 test copies open, its limit/);
  assert.equal(s.hosts.get('agent').launches.length, 2, 'only two Studios were launched');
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

test('with two machines allowed, the one with fewer copies takes it', async () => {
  const s = await setup({
    machines: [{ id: 'win' }, { id: 'agent', os: 'mac', remote: true }, { id: 'mac2', os: 'mac', remote: true }],
    values: { machines: { agent: { 'playtests.allowed': true }, mac2: { 'playtests.allowed': true } } },
  });
  const a = await s.open({ project: 'harbor' });
  s.clock.advance(1000);
  const b = await s.open({ project: 'harbor' });
  assert.deepEqual([a.machine, b.machine], ['agent', 'mac2']);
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

test('a copy on the hub (no machine allows playtests) is built and opened in the data folder', async () => {
  const s = await setup({ values: {} });
  const r = await s.open({ project: 'harbor' }, { rawArgs: { intent: 'hub run' } });
  assert.equal(r.machine, 'win');
  assert.ok(r.file.startsWith(path.join(s.dataDir, 'places', 'copies')));
  assert.ok(isTestCopyFile(r.file));
  assert.equal(r.opened.status, 'connected', JSON.stringify(r.opened));
  assert.equal(r.purpose, 'hub run');
  await s.close(r.opened.target_studio_id);
  assert.equal(fs.existsSync(r.file), false, 'the hub copy is deleted on close');
});
