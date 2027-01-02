// @ts-check
// How many of a machine's "Test copies at once" a multiplayer test takes: one per Studio that plays, so a server and
// 2 clients are 3 (the user 2026-12-26: "a server and 2 clients would be 3 slots"), whoever started it, with the
// processes as a Mac and a Windows PC really list them (a test's server and clients name the copy's own file).
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { createFeature as createSignIn } from '../src/features/signIn/index.js';
import { createFeature as createTestCopies } from '../src/features/testCopies/index.js';

const CAP = (/** @type {number} */ n) => ({ machines: { agent: { 'machines.mode': 'both', 'testCopies.maxPerMachine': n } } });

/** @param {number} cap @param {Record<string, *>} [deps] */
async function setup(cap, deps = {}) {
  const w = await createFakeWorld(/** @type {*} */ ({ values: CAP(cap) }));
  w.router.mode = 'full';
  const repo = fs.mkdtempSync(path.join(w.dataDir, 'repo-'));
  fs.writeFileSync(path.join(repo, 'default.project.json'), '{"name": "Hollow Game", "servePlaceIds": [555]}');
  const project = { id: 'harbor', name: 'Hollow Game', projectPath: path.join(repo, 'default.project.json') };
  const fetch = async (/** @type {*} */ url) => (String(url).startsWith('https://cdn.test/')
    ? new Response(Buffer.from('<roblox place bytes, long enough>'))
    : new Response(JSON.stringify({ location: 'https://cdn.test/place' }), { status: 200, headers: { 'content-type': 'application/json' } }));
  const common = /** @type {*} */ ({ ...w, now: w.clock.now });
  const signIn = createSignIn({ ...common, deps: { placeHost: w.placeHost } });
  const launch = createLaunch({ ...common, deps: { placeHost: w.placeHost, studios: w.studios, signIn: signIn.watch, sleep: w.clock.sleep, findUniverse: async (/** @type {*} */ id) => id } });
  const tc = createTestCopies({
    ...common,
    deps: { launch, signIn: signIn.watch, projects: { find: () => ({ project }), list: () => [project] }, sleep: w.clock.sleep, fetch, credentials: () => ({ apiKey: 'KEY' }), gitState: async () => null, ...deps },
  });
  const host = /** @type {*} */ (w.hosts.get('agent'));
  const open = (/** @type {string} */ purpose, /** @type {*} */ room) => tc.copies.open({ project: 'harbor', purpose }, { room: { waitMs: 1000, ...room } });
  return { ...w, tc, host, open };
}

/** The test's Studios as `ps` shows them: each names the copy's file (-localProjectFile), its Edit's pid and its server's. */
function startTest(/** @type {*} */ host, /** @type {number} */ editPid, /** @type {string|null} */ file, clients = 2) {
  const line = (/** @type {string} */ rest) => `RobloxStudio ${rest}${file ? ` -localProjectFile ${file}` : ''} -playTestSessionGuid guid-${editPid}`;
  const server = host.addProcess({ file, commandLine: line(`-task StartServer -editpid ${editPid} -instanceId StudioServer`) }, 0, editPid);
  for (let i = 0; i < clients; i++) host.addProcess({ file, commandLine: line(`-task StartClient -editpid ${editPid} -parentPid ${server} -instanceId StudioPlayer_${i}`) }, 0, server);
  return server;
}
const pidOf = (/** @type {*} */ host, /** @type {string} */ file) => /** @type {*} */ ([...host.processes.values()].find((/** @type {*} */ p) => p.file === file)).pid;

test('a server and 2 clients an agent starts in its own copy take 3 slots, not 1, 4 or 7', async () => {
  const s = await setup(3);
  const mine = await s.open('duel');
  assert.equal(mine.ok, true, JSON.stringify(mine));
  startTest(s.host, pidOf(s.host, mine.file), mine.file);
  const full = await s.open('next');
  assert.equal(full.ok, false);
  assert.match(full.error, /'agent': 3 of 3 in use \(1 open, 2 more for a multiplayer test's server and players\)/);
});

test('with room for a fourth, another copy opens beside a server and 2 clients', async () => {
  const s = await setup(4);
  const mine = await s.open('duel');
  startTest(s.host, pidOf(s.host, mine.file), mine.file);
  const next = await s.open('next');
  assert.equal(next.ok, true, JSON.stringify(next));
  const full = await s.open('one too many');
  assert.match(full.error, /'agent': 4 of 4 in use \(2 open, 2 more for/);
});

test('a server and 2 clients started from a Studio that is no test copy take 3 slots', async () => {
  const s = await setup(3);
  const own = s.host.addProcess({ placeId: 777, commandLine: 'RobloxStudio -task EditPlace -placeId 777' });
  startTest(s.host, own, null);
  const full = await s.open('next');
  assert.match(full.error, /'agent': 3 of 3 in use \(3 for a multiplayer test's server and players\)/);
});

test("run_playtest's held room and the test that then fills it are the same 3 slots", async () => {
  const s = await setup(4);
  const duel = await s.open('duel', { weight: 3 });
  assert.equal(duel.ok, true, JSON.stringify(duel));
  startTest(s.host, pidOf(s.host, duel.file), duel.file);
  assert.equal((await s.open('beside it')).ok, true, 'the fourth slot is free');
  assert.match((await s.open('full')).error, /'agent': 4 of 4 in use \(2 open, 2 more for/);
});

test('a second copy waits while the memory only fits one, and opens once there is room for it (EDU, 2027-01-01)', async () => {
  const GB = 1024 ** 3;
  const s = await setup(3);
  const mine = await s.open('big game');
  assert.equal(mine.ok, true, JSON.stringify(mine));
  const copy = s.host.processes.get(pidOf(s.host, mine.file));
  Object.assign(copy, { mem: 17.6 * GB, memFree: 7.4 * GB, startedAt: copy.startedAt - 164_000 });
  assert.match((await s.open('second')).error, /'agent': 1 of 3 in use \(1 open\), and its memory fits 1/);

  copy.memFree = 24 * GB; // someone closed another program
  assert.equal((await s.open('second')).ok, true);
  assert.match((await s.open('third')).error, /its memory fits 2/, 'the second has not grown yet, but its memory is counted');
});

test('a test that needs more slots than its machine allows has the machine to itself, never a wait with no end', async () => {
  const s = await setup(2);
  const other = await s.open('other');
  const waits = await s.open('duel', { weight: 3 });
  assert.equal(waits.ok, false, 'not beside another copy');
  await s.tc.copies.closeCopy(other.opened.target_studio_id, 'done');
  const alone = await s.open('duel', { weight: 3 });
  assert.equal(alone.ok, true, JSON.stringify(alone));
});

test("run_playtest's slots leave room for every Studio of an agent's test (openCount others), and not for its own copies'", async () => {
  /** @type {*[]} */
  const windows = [];
  const s = await setup(6, { playSessions: () => windows });
  const mine = await s.open('agent copy', undefined);
  // open() with a room is run_playtest's; an agent's comes without one.
  const agents = await s.tc.copies.open({ project: 'harbor', purpose: 'by hand' });
  const sessionsOf = (/** @type {string} */ parent) => ['server', 'client', 'client'].map((role, i) => ({ machine: 'agent', id: `agent:${parent}-${i}`, role, parent }));
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 1);
  windows.push(...sessionsOf(agents.opened.target_studio_id));
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 3, 'its server and 2 clients');
  windows.push(...sessionsOf(mine.opened.target_studio_id));
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 3, "run_playtest's own test is in its own slots");
  windows.push(...sessionsOf('agent:own'));
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 6, "a test from the user's own Studio takes its 3");
  windows.length = 0;
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 1, 'over: the copy alone again');
});
