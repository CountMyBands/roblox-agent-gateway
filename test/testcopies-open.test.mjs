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
import { isTestCopyFile } from '../src/machines/placeHost.js';
import { TEST_COPIES_ROJO_SYNC_TIMEOUT_SECONDS, TEST_COPIES_TOOLS_LISTED_WAIT_MS } from '../src/constants/testCopies.js';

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
  w.router.mode = o.mode ?? 'full'; // these tests are about what the gateway does in full mode; observe mode: test/testcopies-sweep.test.mjs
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

test('machine choice: only machines that allow playtests; the hub is refused while one does, and with none no copy opens, the hub included', async () => {
  const s = await setup();
  const hub = await s.open({ project: 'harbor', machine: 'win' });
  assert.equal(hub.ok, false);
  assert.match(hub.error, /Playtests are not allowed on 'win'/);
  s.backends.find((b) => b.id === 'agent').state = 'down';
  const down = await s.open({ project: 'harbor' });
  assert.match(down.error, /'agent' allows playtests but is not connected right now/);
  assert.equal(s.hosts.get('agent').launches.length + s.hosts.get('win').launches.length, 0);

  const none = await setup({ values: {} });
  assert.match(String((await none.open({ project: 'harbor' })).error), /^No machine is in Playtests or Both mode, so no test copy was opened\./);
  assert.deepEqual([none.tc.copies.list(), none.tc.copies.playtestMachines()], [[], []], 'run_playtest has no machine for its slots either');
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

test("copies being built or launched count against the limit, so agents asking together never overshoot it, and their machine's app waits to update", async () => {
  const s = await setup(CAP(2));
  const host = s.hosts.get('agent');
  /** @type {boolean[]} */
  const onTheirWay = [];
  const launch = host.launch.bind(host);
  // What the gateway tells the app that wants to update (gateway.js): copies being made, and Studios opening.
  host.launch = async (/** @type {*[]} */ ...a) => { onTheirWay.push(s.tc.copies.comingCount('agent') > 0 && s.launch.launcher.openingOn('agent') > 0); return launch(...a); };
  const results = await Promise.all([1, 2, 3].map((n) => s.open({ project: 'harbor', purpose: `run ${n}` })));
  assert.deepEqual(results.map((r) => r.opened?.status ?? r.status), ['connected', 'connected', 'queued'], JSON.stringify(results.map((r) => r.error ?? r.opened?.status)));
  assert.equal(host.launches.length, 2, 'only two Studios were launched');
  assert.deepEqual(onTheirWay, [true, true]);
  assert.deepEqual([s.tc.copies.comingCount('agent'), s.launch.launcher.openingOn('agent')], [0, 0], 'over once they are open');
  assert.equal((await s.open({ project: 'harbor', ticket: results[2].ticket, release: true })).status, 'released');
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
  const stuck = setTimeout(() => { over = 'still waiting behind the one for the Mac'; s.tc.copies.wakeWaiters(); }, 60_000);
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
  for (const by = Date.now() + 60_000; ;) {
    const got = await s.open({ project: 'harbor', ticket, wait_seconds: 0 });
    if ((got.status !== 'queued' && got.status !== 'opening') || Date.now() > by) return got;
    await new Promise((r) => setTimeout(r, 5));
  }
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
  // The one left there names another place, as a Studio does whose place never opened: not it either, and not ended for it.
  host.processes.clear();
  host.addProcess({ placeId: 111, file: null });
  assert.match((await s.tc.copies.closeCopy(id, 'close_studio')).error, /still open, so it stays the gateway's copy/);
  assert.deepEqual([s.tc.copies.list().map((c) => c.target), host.stops], [[id], []]);
  // Once its window has left the list, no Studio there is it: let go as closed.
  status = 'gone';
  const gone = await s.tc.copies.closeCopy(id, 'idle');
  assert.equal(gone.ok, true, JSON.stringify(gone));
  assert.match(gone.message, /already closed/);
  assert.deepEqual(s.tc.copies.list(), []);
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

  // Its machine cannot say what runs there now: kept, to be asked again.
  const host = s.hosts.get('agent');
  const list = host.listStudioProcesses;
  host.listStudioProcesses = async () => { throw new Error('the app is reconnecting'); };
  s.tc.copies.windowGone(id);
  await settle();
  assert.deepEqual(s.tc.copies.list().map((c) => c.target), [id]);
  host.listStudioProcesses = list;

  // Its Studio is gone (crashed): let go, its slot free.
  for (const pid of [...host.processes.keys()]) host.processes.delete(pid);
  assert.equal(s.tc.copies.windowGone(id), true);
  await settle();
  assert.deepEqual(s.tc.copies.list(), []);
  assert.equal(s.launch.launcher.openedAs(id).outcome, 'closed');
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

// The check is never answered, so without the limit (TEST_COPIES_PICK_SIGN_IN_WAIT_MS) no copy would open at all.
test('N2: a machine whose sign-in check hangs does not hold a copy on another machine', { timeout: 120_000 }, async () => {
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
    const results = await Promise.all([1, 2, 3].map((n) => s.open({ project: 'harbor', machine: 'agent', purpose: `run ${n}` })));
    assert.deepEqual(results.map((r) => r.ok), [true, true, true], JSON.stringify(results.map((r) => r.error)));
  } finally { release(); }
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
  await bake.done;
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

  // Its own file with no project named; any other file opens.
  const t = await setup();
  t.rules.useValues(banned('555'));
  const [listed, other] = ['Place 555.rbxl', 'Some piece.rbxl'].map((name) => { const at = path.join(t.dataDir, name); fs.writeFileSync(at, 'x'); return at; });
  assert.match((await t.open({ place_file: listed })).error, /^Place 555 is on the Places agents can't playtest list/);
  assert.equal(t.hosts.get('agent').launches.length, 0);
  assert.equal((await t.open({ place_file: other })).ok, true);

  // Listed while a run's copy waits for its launch turn: not opened, and its room is free again.
  const late = await setup();
  const r = await late.tc.copies.open({ project: 'harbor', purpose: 'run' }, { room: { waitMs: Infinity, beforeLaunch: async () => { late.rules.useValues(banned('555')); } } });
  assert.match(r.error, /^Place 555 is on the Places agents can't playtest list/);
  assert.deepEqual([late.hosts.get('agent').launches.length, late.tc.copies.openCount('agent')], [0, 0]);
});

