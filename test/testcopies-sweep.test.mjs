// What becomes of test copies once they are open (src/features/testCopies/copies.js): the sweeps close copies left unused,
// unresponsive or with no Studio connected and delete their files, never an active copy or the user's own window, and
// strays only on machines whose Studio list came back; a multiplayer test's Studios take a slot each, whoever started
// it; in observe mode nothing acts. Last, through the whole gateway: a copy that goes away without close_studio, and a
// multiplayer test an agent starts itself.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mockMachine, startGateway, textOf, tmpDir } from './helpers.mjs';
import { placeFromCommandLine } from '../src/machines/hosts/common.js';
import { FakeClock, FakePlaceHost, FakeStudios, createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { createFeature as createTestCopies } from '../src/features/testCopies/index.js';
import { RuleRefusal } from '../src/rules/decision.js';
import { TEST_COPIES_STRAY_CLOSE_MINUTES, TEST_COPIES_STRAY_MIN_AGE_MINUTES, TEST_COPIES_UNRESPONSIVE_CLOSE_MINUTES } from '../src/constants/testCopies.js';

const MIN = 60000;

/** One playtest machine, 'agent'. agent: its settings; mode: the gateway's own (full: it acts); deps: more for the copies. */
async function setup({ agent = {}, mode = 'full', deps = {} } = {}) {
  const w = await createFakeWorld({ values: { machines: { agent: { 'machines.mode': 'both', ...agent } } } });
  w.router.mode = mode;
  const active = new Set();
  const unresponsive = [];
  const launch = createLaunch({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, studios: w.studios, sleep: w.clock.sleep, findUniverse: async (id) => id } });
  const tc = createTestCopies({
    ...w, now: w.clock.now,
    deps: {
      launch, projects: { find: () => ({ project: { id: 'harbor', name: 'Hollow' } }) }, gitState: async () => null, sleep: w.clock.sleep,
      fetch: async (url) => (String(url).startsWith('https://cdn') ? new Response('<roblox place bytes here>') : Response.json({ location: 'https://cdn/x' })),
      credentials: () => ({ apiKey: 'K' }), isActive: (id) => active.has(id), unresponsive: () => unresponsive, ...deps,
    },
  });
  const openCopy = async (purpose = 'sweep test') => {
    const r = (await tc.tools[0].handler({ project: 'harbor', place_id: 1, purpose })).structuredContent;
    assert.equal(r.opened?.status, 'connected', JSON.stringify(r));
    w.clock.advance(1000);
    return r;
  };
  /** A copy run_playtest asks for, which waits for room a second at most. */
  const runCopy = (purpose, room) => tc.copies.open({ project: 'harbor', place_id: 1, purpose }, { room: { waitMs: 1000, ...room } });
  return { ...w, launch, tc, openCopy, runCopy, active, unresponsive, sweep: () => tc.copies.sweep() };
}

test('a copy no tool touched for testCopies.idleCloseMinutes is closed and its file deleted; a touch resets the clock, a machine has minutes of its own, and 0 never closes', async () => {
  const s = await setup();
  const r = await s.openCopy();
  const id = r.opened.target_studio_id;
  s.clock.advance(9 * MIN);
  assert.deepEqual(await s.sweep(), []);
  s.tc.copies.touch(id);
  s.clock.advance(9 * MIN);
  assert.deepEqual(await s.sweep(), []);
  s.clock.advance(2 * MIN);
  const closed = await s.sweep();
  assert.equal(closed.length, 1);
  assert.equal(closed[0].target_studio_id, id);
  assert.equal(s.hosts.get('agent').files.has(r.file), false);
  assert.deepEqual(s.tc.copies.list(), []);
  const d = s.decisions().find((x) => x.rule === 'testCopies.idleCloseMinutes');
  assert.equal(d.action, 'close');
  assert.match(d.summary, /"sweep test".*unused for 11 min/);

  const short = await setup({ agent: { 'testCopies.idleCloseMinutes': 3 } });
  await short.openCopy();
  short.clock.advance(4 * MIN);
  assert.equal((await short.sweep()).length, 1, 'well before the default 10');
  const never = await setup({ agent: { 'testCopies.idleCloseMinutes': 0 } });
  await never.openCopy();
  never.clock.advance(120 * MIN);
  assert.deepEqual(await never.sweep(), []);
});

test('an active copy is never closed, and the reason is recorded once', async () => {
  const s = await setup();
  const r = await s.openCopy();
  s.active.add(r.opened.target_studio_id);
  s.clock.advance(30 * MIN);
  assert.deepEqual(await s.sweep(), []);
  s.clock.advance(MIN);
  assert.deepEqual(await s.sweep(), []);
  assert.equal(s.decisions().filter((x) => x.constant === 'testCopies.TEST_COPIES_NEVER_CLOSE_ACTIVE').length, 1);
  s.active.clear();
  assert.equal((await s.sweep()).length, 1);
});

test('a copy unresponsive long enough is closed; one held active is spared', async () => {
  const s = await setup();
  const a = await s.openCopy('a');
  const b = await s.openCopy('b');
  const since = new Date(s.clock.now() - TEST_COPIES_UNRESPONSIVE_CLOSE_MINUTES * MIN).toISOString();
  s.unresponsive.push({ targetStudioId: a.opened.target_studio_id, since }, { targetStudioId: b.opened.target_studio_id, since });
  s.active.add(b.opened.target_studio_id);
  const closed = await s.sweep();
  assert.deepEqual(closed.map((c) => c.target_studio_id), [a.opened.target_studio_id]);
  assert.ok(s.decisions().some((x) => x.constant === 'testCopies.TEST_COPIES_UNRESPONSIVE_CLOSE_MINUTES' && x.action === 'close'));
});

test('a copy process with no listed Studio is closed after the stray time, once old enough, on every second sweep', async () => {
  const s = await setup();
  const agent = s.hosts.get('agent');
  const file = `${agent.placesDir}/harbor-20261204-100000.v3.rbxl`;
  agent.files.set(file, Buffer.from('x'));
  const pid = agent.addProcess({ file }, 0);
  const user = agent.addProcess({ file: '/Users/tester/Games/Mine.rbxl' }, 0);
  await s.sweep(); // first seen
  s.clock.advance(TEST_COPIES_STRAY_CLOSE_MINUTES * MIN);
  assert.deepEqual(await s.sweep(), [], 'strays are judged on every second sweep');
  assert.deepEqual(await s.sweep(), [], 'not old enough yet');
  s.clock.advance((TEST_COPIES_STRAY_MIN_AGE_MINUTES - TEST_COPIES_STRAY_CLOSE_MINUTES) * MIN);
  await s.sweep();
  const closed = await s.sweep();
  assert.deepEqual(closed, [{ ok: true, machine: 'agent', pid, closed: true }]);
  assert.equal(agent.files.has(file), false);
  assert.ok(agent.processes.has(user), "the user's own window is never touched");
  assert.ok(s.decisions().some((x) => x.constant === 'testCopies.TEST_COPIES_STRAY_CLOSE_MINUTES'));
});

test('strays are not judged on a machine whose Studio list failed', async () => {
  const s = await setup();
  const agent = s.hosts.get('agent');
  agent.addProcess({ file: `${agent.placesDir}/harbor-20261204-100000.v3.rbxl` }, 3600);
  s.studios.failing.add('agent');
  for (let i = 0; i < 6; i++) { await s.sweep(); s.clock.advance(5 * MIN); }
  assert.equal(agent.processes.size, 1);
  assert.equal(agent.stops.length, 0);
});

// A frozen test: its Edit Studio is gone, its players still run and never list. They named their file with / on Windows,
// so the room check counted them, run_playtest's slots did not, and nothing closed them: runs waited there with no end.
const PLAYER = (editPid, file, i) => {
  const commandLine = `RobloxStudioBeta.exe -task StartClient -localProjectFile ${file.replaceAll('\\', '/')} -editpid ${editPid} -instanceId StudioPlayer_${i}`;
  return { file: placeFromCommandLine(commandLine).file, commandLine };
};

test("players left by a test whose Studio is gone take room in run_playtest's slots, and are closed as strays", async () => {
  const s = await setup();
  const agent = s.hosts.get('agent');
  const file = 'C:\\Users\\me\\AppData\\Local\\RAG\\places\\harbor-20261230-020746.v3.rbxl';
  const pids = [0, 1].map((i) => agent.addProcess(PLAYER(99, file, i), 3600));
  await s.sweep();
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 2, 'the slots see what the room check counts');
  s.clock.advance(TEST_COPIES_STRAY_CLOSE_MINUTES * MIN);
  await s.sweep();
  const closed = await s.sweep();
  assert.deepEqual(closed.map((c) => c.pid).sort(), [...pids].sort());
  await s.sweep();
  await s.sweep();
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 0);
});

test("an open copy's own players are never strays; once its Studio is gone, the copy is over and they are", async () => {
  const s = await setup();
  const agent = s.hosts.get('agent');
  const copy = await s.openCopy('duel');
  const edit = [...agent.processes.values()].find((p) => p.file === copy.file);
  const pids = [0, 1].map((i) => agent.addProcess(PLAYER(edit.pid, copy.file, i), 3600));
  const rounds = async (n) => { for (let i = 0; i < n; i++) { s.tc.copies.touch(copy.opened.target_studio_id); await s.sweep(); s.clock.advance(MIN); } };
  await rounds(8);
  assert.ok(pids.every((p) => agent.processes.has(p)), 'its players are left alone');
  assert.equal(s.tc.copies.openCount('agent', { others: true }), 1, 'and are not counted as copies of their own');
  agent.processes.delete(edit.pid);
  s.tc.copies.windowGone(copy.opened.target_studio_id);
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual(s.tc.copies.list(), [], "players do not keep a gone copy's place");
});

// A multiplayer test takes one of its machine's "Test copies at once" per Studio that plays, so a server and 2 clients
// are 3 (the user 2026-12-26: "a server and 2 clients would be 3 slots"), with the processes as a PC really lists them.

/** The test's Studios as `ps` shows them: each names the copy's file (-localProjectFile), its Edit's pid and its server's. */
function startTest(/** @type {*} */ host, /** @type {number} */ editPid, /** @type {string|null} */ file, clients = 2) {
  const line = (/** @type {string} */ rest) => `RobloxStudio ${rest}${file ? ` -localProjectFile ${file}` : ''} -playTestSessionGuid guid-${editPid}`;
  const server = host.addProcess({ file, commandLine: line(`-task StartServer -editpid ${editPid} -instanceId StudioServer`) }, 0, editPid);
  for (let i = 0; i < clients; i++) host.addProcess({ file, commandLine: line(`-task StartClient -editpid ${editPid} -parentPid ${server} -instanceId StudioPlayer_${i}`) }, 0, server);
  return server;
}
const pidOf = (/** @type {*} */ host, /** @type {string} */ file) => /** @type {*} */ ([...host.processes.values()].find((/** @type {*} */ p) => p.file === file)).pid;

test('a server and 2 clients an agent starts in its own copy take 3 slots, not 1, 4 or 7', async () => {
  const s = await setup({ agent: { 'testCopies.maxPerMachine': 3 } });
  const host = s.hosts.get('agent');
  const mine = await s.runCopy('duel');
  assert.equal(mine.ok, true, JSON.stringify(mine));
  startTest(host, pidOf(host, mine.file), mine.file);
  const full = await s.runCopy('next');
  assert.equal(full.ok, false);
  assert.match(full.error, /'agent': 3 of 3 in use \(1 open, 2 more for a multiplayer test's server and players\)/);
});

test('a test that needs more slots than its machine allows has the machine to itself, never a wait with no end', async () => {
  const s = await setup({ agent: { 'testCopies.maxPerMachine': 2 } });
  const other = await s.runCopy('other');
  const waits = await s.runCopy('duel', { weight: 3 });
  assert.equal(waits.ok, false, 'not beside another copy');
  await s.tc.copies.closeCopy(other.opened.target_studio_id, 'done');
  const alone = await s.runCopy('duel', { weight: 3 });
  assert.equal(alone.ok, true, JSON.stringify(alone));
});

test("run_playtest's slots leave room for every Studio of an agent's test (openCount others), and not for its own copies'", async () => {
  /** @type {*[]} */
  const windows = [];
  const s = await setup({ agent: { 'testCopies.maxPerMachine': 6 }, deps: { playSessions: () => windows } });
  const mine = await s.runCopy('a run');
  const agents = await s.openCopy('by hand');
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

const V2_COPY = '/Users/tester/.rag/places/jungle-base-20261203-041302.rbxl';

test('observe mode: every place host the launch feature hands out refuses launch, stopStudio and writePlace (the lowest layer)', async () => {
  const s = await setup({ mode: 'observe' });
  const agent = s.hosts.get('agent');
  const reach = s.launch.hostFor('agent');
  assert.ok('host' in reach);
  const pid = agent.addProcess({ file: V2_COPY }, 600);
  for (const call of [() => reach.host.stopStudio(pid, { file: V2_COPY }), () => reach.host.launch({ placeId: 1 }, { background: true }), () => reach.host.writePlace('x-20261204-100000.v3.rbxl', Buffer.from('x'))]) {
    await assert.rejects(call(), (e) => e instanceof RuleRefusal && /tools\.GATEWAY_MODE/.test(e.message));
  }
  await assert.rejects(reach.host.stopStudio(pid), RuleRefusal, 'a second refusal of the same kind still refuses');
  assert.deepEqual(agent.stops, []);
  assert.equal(agent.launches.length, 0);
  assert.ok(agent.processes.has(pid) && agent.files.size === 0);
  // Reads still work, and the host keeps its own state (private fields included).
  assert.equal((await reach.host.listStudioProcesses()).length, 1);
  assert.equal(reach.host.os, 'mac');
  assert.deepEqual(s.decisions().filter((d) => d.constant === 'tools.GATEWAY_MODE').map((d) => d.detail.kind).sort(), ['host.launch', 'host.stopStudio', 'host.writePlace']);

  s.router.mode = 'full';
  await s.launch.hostFor('agent').host.stopStudio(pid);
  assert.equal(agent.processes.has(pid), false, 'full mode: the same host acts');
});

// Through the whole gateway (real router, studios feature, test copies and the dashboard API; mock Studio MCP servers,
// fake place hosts and windows).

/** @type {Awaited<ReturnType<typeof startGateway>>} */
let g;
let studios;
let hosts;
let placeFile;
/** @type {{machine: string, label: string, o: *}[]} the launcher's windows taken */
const windowsTaken = [];

before(async () => {
  const files = tmpDir();
  const repo = fs.mkdtempSync(path.join(files, 'repo-'));
  fs.writeFileSync(path.join(repo, 'default.project.json'), JSON.stringify({ name: 'Hollow Game' }));
  placeFile = path.join(files, 'Hollow.rbxl');
  fs.writeFileSync(placeFile, '<roblox place: enough bytes to be a place>');
  const projects = { find: (p) => (p === 'harbor' ? { project: { id: 'harbor', name: 'Hollow Game', projectPath: path.join(repo, 'default.project.json') } } : { error: `No Rojo project '${p}'.` }) };

  const clock = new FakeClock();
  studios = new FakeStudios();
  hosts = new Map([
    ['win', new FakePlaceHost({ machine: 'win', clock, studios, disk: true })],
    ['agent', new FakePlaceHost({ machine: 'agent', os: 'mac', clock, studios })],
  ]);
  g = await startGateway([
    mockMachine('win', { MOCK_STUDIOS: '[]' }),
    mockMachine('agent', { MOCK_STUDIOS: '[]' }),
    mockMachine('main-pc', {}),
  ], {
    mode: 'full',
    values: [
      { rule: 'machines.mode', scope: 'machine', target: 'agent', value: 'both' },
      { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', value: 1 },
      // The hub plays by default (hubDefault); here only 'agent' takes copies.
      { rule: 'machines.mode', scope: 'machine', target: 'win', value: 'developer' },
    ],
    deps: {
      placeHost: (machine) => hosts.get(machine) ?? null,
      projects,
      features: {
        scripted: { sleep: async () => {}, quietWindow: async (machine, task, label, o) => { windowsTaken.push({ machine, label, o }); return task(); } },
        launch: { studios, sleep: clock.sleep, findUniverse: async (id) => id },
        testCopies: {
          gitState: async () => null,
          // Waiting for room would mean the dead copy still held the slot.
          sleep: async () => { throw new Error('waited for room: the slot was never freed'); },
        },
      },
    },
  });
});
after(async () => { await g?.close(); });

const json = (result) => JSON.parse(textOf(result));

test('a test copy that crashes (or is closed by hand) frees its slot at once: the next copy opens without waiting, and the map drops it', async () => {
  const S = g.gw.features.studios.studios;
  const first = json(await g.call('open_test_copy', { project: 'harbor', place_file: placeFile, intent: 'First run' }));
  assert.equal(first.ok, true, JSON.stringify(first));
  const target = first.opened.target_studio_id;
  assert.match(target, /^agent:/);
  // The agent machine's Studio list shows the window (as the router's list does)...
  S.noteListed('agent', [{ id: target.slice('agent:'.length), name: path.basename(first.file) }]);
  assert.deepEqual((await g.api('GET', '/devices-map')).body.testCopies.map((c) => [c.target, c.state]), [[target, 'open']]);

  // ...then Studio dies without close_studio: the process ends and the window leaves the list.
  const host = hosts.get('agent');
  for (const [pid, p] of host.processes) if (p.file === first.file) host.processes.delete(pid);
  studios.remove(target);
  await g.call('list_roblox_studios', { fresh: true }); // the mock lists nothing on 'agent': the studios feature sees the window go

  assert.deepEqual((await g.api('GET', '/devices-map')).body.testCopies, [], 'not left as starting or open');
  assert.equal(g.gw.features.launch.launcher.openedAs(target).outcome, 'closed');
  assert.ok((await g.activity()).some((e) => e.type === 'test-copy' && /left the Studio list .*slot is free/.test(e.message)));

  const second = json(await g.call('open_test_copy', { project: 'harbor', place_file: placeFile, intent: 'Second run' }));
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.machine, 'agent');
  assert.ok(!(await g.activity()).some((e) => e.kind === 'decision' && e.rule === 'testCopies.maxPerMachine'), 'never held or refused for room');
  await g.call('close_studio', { target_studio_id: second.opened.target_studio_id, intent: 'Done' });
});

// PLAYTESTS_AGENT_TESTS_TAKE_TURN: it waits its turn as run_playtest's does, so its Studios never sign the machine's account out.
test("an agent's multi-client test started with execute_luau takes the launcher's window for its machine, counted as a start there; other Luau does not", async () => {
  const plain = await g.call('execute_luau', { target_studio_id: 'main-pc:alpha', code: 'return 1', datamodel_type: 'Edit', intent: 'Add up' });
  assert.equal(plain.isError, false, textOf(plain));
  assert.deepEqual(windowsTaken, []);
  const started = await g.call('execute_luau', { target_studio_id: 'main-pc:alpha', code: 'task.spawn(function() game:GetService("StudioTestService"):ExecuteMultiplayerTestAsync(2, {}) end) return "started"', datamodel_type: 'Edit', intent: 'Start two players' });
  assert.equal(started.isError, false, textOf(started));
  assert.deepEqual(windowsTaken, [{ machine: 'main-pc', label: "an agent's multiplayer test in main-pc:alpha", o: { starts: true } }]);
});

test('a second copy waits while the memory only fits one, and opens once there is room for it (2027-01-01)', async () => {
  const GB = 1024 ** 3;
  const s = await setup({ agent: { 'testCopies.maxPerMachine': 3 } });
  const host = s.hosts.get('agent');
  const mine = await s.runCopy('big game');
  assert.equal(mine.ok, true, JSON.stringify(mine));
  const copy = host.processes.get(pidOf(host, mine.file));
  Object.assign(copy, { mem: 17.6 * GB, memFree: 7.4 * GB, startedAt: copy.startedAt - 164_000 });
  assert.match((await s.runCopy('second')).error, /'agent': 1 of 3 in use \(1 open\), and its memory fits 1/);

  copy.memFree = 24 * GB; // someone closed another program
  assert.equal((await s.runCopy('second')).ok, true);
  assert.match((await s.runCopy('third')).error, /its memory fits 2/, 'the second has not grown yet, but its memory is counted');
});
