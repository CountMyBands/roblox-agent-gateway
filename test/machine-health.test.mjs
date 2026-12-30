// playtests.takeOutFailingMachines: a machine that fails twice in a row to open and connect a test copy, or to bring up
// a whole multi-client test, is checked with an empty place at once. It opens and plays: the game was at fault and the
// machine stays in. It fails too: the machine takes no playtests until a later trial passes. The real launcher, test copies, router pick
// and run_playtest over pretend machines (src/machines/placeHostFake.js): nothing starts a Studio, and minutes pass at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { createFeature as createSignIn } from '../src/features/signIn/index.js';
import { createFeature as createTestCopies } from '../src/features/testCopies/index.js';
import { createFeature as createScripted } from '../src/features/scripted/index.js';
import { createMachineHealth } from '../src/features/scripted/machineHealth.js';
import { createFeature as createStatus } from '../src/features/status/index.js';
import { allThere } from './copy-code.mjs';
import { STUDIO_LAUNCH_CONNECT_TIMEOUT_MS } from '../src/constants/launches.js';

const RULE = 'playtests.takeOutFailingMachines';
const MINUTE = 60_000;
const text = (/** @type {*} */ value, isError = false) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], isError });
const textOf = (/** @type {*} */ r) => r.content.map((/** @type {*} */ c) => c.text).join('\n');

/** A game with the PlayTest harness, one unit module and a two-player suite. @param {string} dataDir */
function repo(dataDir) {
  const root = fs.mkdtempSync(path.join(dataDir, 'game-'));
  const server = path.join(root, 'src/Common/Server/Services/Core/PlayTest');
  const client = path.join(root, 'src/Common/Client/Controllers/Core/PlayTest');
  for (const dir of [path.join(server, 'Units'), path.join(server, 'Suites'), client]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(server, 'Service.lua'), 'return {}');
  fs.writeFileSync(path.join(client, 'Controller.lua'), 'return {}');
  fs.writeFileSync(path.join(client, 'Runner.lua'), 'return {}');
  fs.writeFileSync(path.join(server, 'Units', 'Math.lua'), 'return {}');
  fs.writeFileSync(path.join(server, 'Suites', 'Duel.lua'), '-- clients = 2\nreturn {}');
  fs.writeFileSync(path.join(root, 'default.project.json'), '{"name": "Hollow Game", "servePlaceIds": [555]}');
  return { id: 'harbor', name: 'Hollow Game', projectPath: path.join(root, 'default.project.json') };
}

/** @param {*} t @param {{machines?: string[], values?: *, dataDir?: string}} [o] */
async function setup(t, { machines = ['agent'], values = {}, dataDir } = {}) {
  const w = await createFakeWorld({
    machines: [{ id: 'win' }, ...machines.map((id) => ({ id, os: /** @type {const} */ ('mac'), remote: true }))],
    values: { machines: Object.fromEntries(machines.map((id) => [id, { 'machines.mode': 'playtest', 'testCopies.keepStudioOpen': false, 'studio.launch.gapMs': 15_000, ...values }])) },
  });
  w.router.mode = 'full';
  // players(machine, trial): how many of a multi-client test's players come up there; trial: in the gateway's empty place.
  const s = /** @type {*} */ ({ ...w, updating: false, players: () => 2, plays: [], trialSessions: 0 });
  /** @type {Set<string>} copies whose multi-client test is a trial's */
  const trials = new Set();
  /** @type {Set<string>} copies a multi-client test was started in: its server and players are Studios of their own */
  const tested = new Set();
  const project = repo(w.dataDir);
  const common = /** @type {*} */ ({ ...w, now: w.clock.now, ...(dataDir ? { dataDir } : {}) });
  const fetch = async (/** @type {*} */ url) => (String(url).startsWith('https://cdn.test/')
    ? new Response(Buffer.from('<roblox place bytes, long enough>'))
    : new Response(JSON.stringify({ location: 'https://cdn.test/place' }), { status: 200, headers: { 'content-type': 'application/json' } }));
  s.signIn = createSignIn({ ...common, deps: { placeHost: w.placeHost } });
  s.launch = createLaunch({ ...common, deps: {
    placeHost: w.placeHost, studios: w.studios, signIn: s.signIn.watch, sleep: w.clock.sleep, findUniverse: async (/** @type {*} */ id) => id,
    onLaunchSettled: (/** @type {*} */ r) => s.scripted.machineHealth?.launchSettled(r),
    startPageWindowOf: async (/** @type {string} */ machine, /** @type {number} */ pid) => {
      const home = (w.studios.windows.get(machine) ?? []).find((/** @type {*} */ x) => x.noPlace && /** @type {*} */ (w.hosts.get(machine)).windowPids.get(x.id) === pid);
      return home ? `${machine}:${home.id}` : null;
    },
  } });
  s.tc = createTestCopies({ ...common, deps: { launch: s.launch, signIn: s.signIn.watch, projects: { find: () => ({ project }), list: () => [project] }, sleep: w.clock.sleep, fetch, credentials: () => ({ apiKey: 'KEY' }), gitState: async () => null } });
  const forward = async (/** @type {string} */ name, /** @type {*} */ { target_studio_id: target, code = '' }) => {
    const machine = target.split(':')[0];
    const host = /** @type {*} */ (w.hosts.get(machine));
    if (code.includes('ExecuteMultiplayerTestAsync')) {
      const trial = code.includes('"Trial":true');
      tested.add(target);
      if (trial) { s.trialSessions++; trials.add(target); } else s.sessions = (s.sessions ?? 0) + 1;
      const pid = host.windowPids.get(target.split(':')[1]);
      host.addPlayTest(pid, s.players(machine, trial));
      return text('STARTED');
    }
    if (code.includes('"WAITING"')) {
      for (const p of [...host.parents.keys()]) host.processes.delete(p);
      if (trials.has(target)) return text({ Joined: s.players(machine, true), Clients: 2 });
      if (s.players(machine, false) < 2) return text({ Ok: false, Cases: [{ Suite: '(harness)', Case: '(run)', Status: 'fail', Message: 'the test ended without a report' }] });
      return text({ Ok: true, Cases: [{ Suite: 'Duel', Case: 'sees the other player', Status: 'pass', Checks: 1 }] });
    }
    if (code.includes('"CLEAN "')) return text('CLEAN 1');
    if (code.includes('Instance.new("ModuleScript")')) return text('OK 5 PlayTest PlayTest AT {"Server":["ServerScriptService","PlayTest"],"Client":["ReplicatedStorage","PlayTest"]} LOADQ 0');
    if (code.includes('SOURCES_CHECK')) return text(allThere(code));
    if (code.includes('"GatewayCode"')) return text('ready');
    if (code.includes('UNITS_NOT_STARTED')) return text({ Ok: true, Cases: [{ Suite: 'Math', Case: 'adds', Status: 'pass', Checks: 1 }] });
    if (code.includes('RunUnits')) return text('STARTED');
    return text('ACKED');
  };
  s.scripted = createScripted({ ...common, deps: {
    studios: { list: async () => ({ studios: [...tested].map((id) => ({ target_studio_id: id, playSessions: [['server', 1], ['client', 2], ['client', 3]].map(([role, n]) => ({ target_studio_id: `${id}-${n}`, role })) })) }) },
    testCopies: s.tc, forward, sleep: w.clock.sleep, projects: { find: () => ({ project }), list: () => [project] },
    closeStudio: (/** @type {*} */ a) => s.launch.closer.close(a), updatePending: () => s.updating,
    playtests: { tools: [
      { name: 'wait_for_playtest', handler: async () => text({ status: 'granted', ticket: 'pt_1' }) },
      { name: 'start_stop_play', handler: async (/** @type {*} */ a) => { s.plays.push([a.target_studio_id.split(':')[0], a.is_start]); return s.playFails ? text('Studio said no', true) : text('READY'); } },
    ] },
  } });
  w.router.use({ hooks: { outOfPool: (/** @type {string} */ m) => s.scripted.machineHealth?.outOf(m) ?? null } });
  s.status = createStatus({ ...common, deps: { scripted: s.scripted, testCopies: s.tc.copies } });
  s.host = w.hosts.get(machines[0]);
  s.open = async (/** @type {*} */ args = {}) => (await s.tc.tools[0].handler({ project: 'harbor', ...args }, { intent: 'A copy by hand' })).structuredContent;
  s.run = async (/** @type {*} */ args) => JSON.parse(textOf(await s.scripted.tools[0].handler({ project: 'harbor', async: false, ...args }, { intent: 'Check the round' })));
  s.said = () => w.decisions().filter((d) => d.rule === RULE);
  s.pool = (/** @type {string} */ m) => s.status.tools.find((/** @type {*} */ x) => x.name === 'gateway_status').handler({}, {}).then((/** @type {*} */ r) => JSON.parse(textOf(r)).machines.find((/** @type {*} */ x) => x.name === m).playtestPool);
  /** Lets background work run until cond holds. */
  s.until = async (/** @type {() => boolean} */ cond) => { for (let i = 0; i < 200_000 && !cond(); i++) await new Promise((r) => setImmediate(r)); assert.ok(cond(), 'in time'); };
  /** One copy opened by hand, until its launch has settled either way. */
  s.launched = async () => { await s.open(); await s.until(() => !s.launch.launcher.summary().active.length); };
  /** Until a machine's check has failed too and it is out of the pool. */
  s.takenOut = (/** @type {string} */ m = machines[0]) => s.until(() => { const o = s.scripted.machineHealth.outOf(m); return Boolean(o) && !o.checking; });
  /** Until a machine's check is over, either way. */
  s.checked = (/** @type {string} */ m = machines[0]) => s.until(() => !s.scripted.machineHealth.outOf(m)?.checking);
  t.after(() => s.scripted.stop());
  return s;
}
/** A machine's Studios never connect, or do again. */
const broken = (/** @type {*} */ host) => { host.plan.connectAfterMs = null; };
const fixed = (/** @type {*} */ host) => { host.plan.connectAfterMs = 0; };
const isTrial = (/** @type {*} */ launch) => /playtest-trial-/.test(launch.spec.file ?? '');
/** One game's place never opens on a machine that is fine; undo: that game is fixed. @returns {() => void} */
const brokenGame = (/** @type {*} */ host) => {
  const { launch } = host;
  host.launch = (/** @type {*} */ spec, /** @type {*} */ o) => { (isTrial({ spec }) ? fixed : broken)(host); return launch.call(host, spec, o); };
  return () => { host.launch = launch; fixed(host); };
};

test('one broken game failing on machine after machine leaves every one of them in the pool, and each run says it was the game', async (t) => {
  const machines = ['agent', 'home', 'igloo'];
  const s = await setup(t, { machines });
  const undo = machines.map((m) => brokenGame(s.hosts.get(m)));
  for (const m of machines) {
    s.rules.useValues({ ...s.rules.values, global: { 'playtests.order': [m, ...machines.filter((x) => x !== m)] } });
    const first = await s.run({ suites: [] });
    assert.equal(first.verdict, 'untested');
    assert.doesNotMatch(JSON.stringify(first), /empty place/, 'one failure is chance');
    const second = await s.run({ suites: [] });
    assert.equal(second.verdict, 'untested');
    assert.match(JSON.stringify(second), new RegExp(`'${m}' then opened and played an empty place, so this is put down to the game's place, not the machine`));
    assert.deepEqual(await s.pool(m), { in: true }, m);
  }
  assert.equal(s.said().filter((/** @type {*} */ d) => /^Took /.test(d.summary)).length, 0);
  assert.equal(s.said().filter((/** @type {*} */ d) => /stays in the playtest pool: .* put down to the game's place/.test(d.summary)).length, 3);
  // Every other game goes on at once.
  for (const u of undo) u();
  assert.equal((await s.run({ suites: [] })).verdict, 'passed');
});

test('a run that asks only after the check is over (it had more suites to play) still hears how it went', async (t) => {
  const s = await setup(t);
  let at = 1000;
  let passes = true;
  const health = createMachineHealth({ rules: s.rules, activity: s.activity, now: () => at, sleep: (ms) => (ms ? new Promise(() => {}) : Promise.resolve()), trial: async () => (passes ? { ok: true } : { ok: false, why: 'x' }) });
  t.after(() => health.stop());
  health.note('agent', 'session', false, 'no players');
  health.note('agent', 'session', false, 'no players');
  await s.until(() => !health.outOf('agent'));
  assert.equal(await health.verdict('agent', at), 'passed');
  at += 1;
  assert.equal(await health.verdict('agent', at), null, 'an older check says nothing of a newer failure');
  passes = false;
  health.note('agent', 'copy', false, 'y');
  health.note('agent', 'copy', false, 'y');
  await s.until(() => health.outOf('agent')?.checking === false);
  assert.equal(await health.verdict('agent', at), 'failed');
});

test('while a machine is checked no new copy goes there; asked for by name, it is refused with the reason', async (t) => {
  const s = await setup(t, { machines: ['agent', 'home'] });
  s.rules.useValues({ ...s.rules.values, global: { 'playtests.order': ['agent', 'home'] } });
  broken(s.host);
  await s.open();
  await s.until(() => !s.launch.launcher.summary().active.length);
  await s.open();
  await s.until(() => Boolean(s.scripted.machineHealth.outOf('agent')));
  assert.equal(s.scripted.machineHealth.outOf('agent').checking, true);
  assert.equal(s.router.outOfPlaytests('agent'), false, 'one being checked is not out');
  const pool = await s.pool('agent');
  assert.equal(pool.in, true);
  assert.equal(pool.checking, true);
  assert.match(pool.why, /2 test copies in a row/);
  assert.deepEqual(s.router.pickPlaytestMachines({}).candidates, ['home']);
  const asked = s.router.pickPlaytestMachines({ asked: 'agent' });
  assert.match(asked.refusal.summary, /'agent' is being checked before it takes more playtests: 2 test copies in a row/);
  assert.match(asked.refusal.agentText, /is being checked before it takes more playtests/);
  const before = s.host.launches.length;
  assert.equal((await s.run({ suites: [] })).verdict, 'passed');
  assert.equal(s.hosts.get('home').launches.length, 1);
  assert.ok(s.host.launches.slice(before).every(isTrial), 'only its trial starts there');
});

test('two copies in a row that never connect, and an empty place that fails too, take a machine out; it is back only after a trial opens, connects, plays and stops there', async (t) => {
  const s = await setup(t);
  broken(s.host);
  await s.launched();
  assert.equal(s.said().length, 0, 'one failure is chance');
  await s.launched();
  await s.takenOut();
  assert.equal(s.router.outOfPlaytests('agent'), true);
  const [checking, taken] = s.said();
  assert.match(checking.summary, /^Checking agent label with an empty place before it takes more playtests: 2 test copies in a row did not open and connect there/);
  assert.equal(taken.action, 'hold');
  assert.match(taken.summary, /^Took agent label out of the playtest pool: 2 test copies in a row did not open and connect there \(.+\), and an empty place failed there too \(.+\); its next trial is at \d\d:\d\dZ$/);
  const pool = await s.pool('agent');
  assert.equal(pool.in, false);
  assert.match(pool.why, /2 test copies in a row/);
  assert.equal(Date.parse(pool.nextTrialAt) - Date.parse(pool.since), 2 * MINUTE);

  // Trials fail while it is broken, each after a longer gap.
  await s.until(() => s.said().length >= 4);
  const at = s.host.launches.map((/** @type {*} */ l) => l.at);
  const gaps = s.said().slice(1, 4).map((/** @type {*} */ d) => d.detail.failedTrials);
  assert.deepEqual(gaps, [1, 2, 3]);
  assert.ok(at[3] - at[2] >= 2 * MINUTE && at[4] - at[3] >= 4 * MINUTE, 'the gaps grow');
  const refused = await s.open({ machine: 'agent' });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /'agent' is out of the playtest pool: 2 test copies in a row .* once a trial passes there/);

  fixed(s.host);
  await s.until(() => s.said().at(-1).action === 'other');
  assert.match(s.said().at(-1).summary, /^agent label takes playtests again: it opened and played an empty place$/);
  assert.deepEqual(s.plays, [['agent', true], ['agent', false]]);
  assert.match(s.host.launches.at(-1).spec.file, /playtest-trial-\d{8}-\d{6}\.v3\.rbxlx$/, 'an empty place, no game of anybody’s');
  assert.equal(s.tc.copies.list().length, 0, 'the trial closed its copy');
  assert.equal(s.router.outOfPlaytests('agent'), false);
  assert.deepEqual(await s.pool('agent'), { in: true });
  assert.equal((await s.open()).ok, true);
});

test('Play that does not start fails a trial too', async (t) => {
  const s = await setup(t);
  broken(s.host);
  s.playFails = true;
  await s.launched();
  await s.launched();
  await s.takenOut();
  fixed(s.host);
  await s.until(() => s.said().length >= 3);
  assert.match(s.said()[2].summary, /stays out of the playtest pool: its trial failed \(Play did not start: Studio said no\)/);
  assert.equal(s.tc.copies.list().length, 0);
});

test('with every machine out, runs wait, say why, and go on once one is back', async (t) => {
  const s = await setup(t);
  broken(s.host);
  await s.launched();
  await s.launched();
  await s.takenOut();
  const started = JSON.parse(textOf(await s.scripted.tools[0].handler({ project: 'harbor', suites: [], async: true }, { intent: 'Check the round' })));
  // Far past the two minutes a run waits for a machine that is only away.
  const since = s.clock.now();
  await s.until(() => s.clock.now() - since > 30 * MINUTE);
  const [waiting] = s.scripted.runs.list();
  assert.equal(waiting.state, 'running', JSON.stringify(waiting));
  const look = textOf(await s.scripted.tools[1].handler({ run: started.run, wait_seconds: 0 }, {}));
  assert.match(look, /no machine can take one now: 'agent' is out of the playtest pool: 2 test copies in a row/);
  fixed(s.host);
  await s.until(() => s.scripted.runs.list()[0].state !== 'running');
  assert.equal(s.scripted.runs.list()[0].state, 'passed');
});

test('a machine that is out sends a run to the others; a run cancelled as its players join counts for nothing', async (t) => {
  const s = await setup(t, { machines: ['agent', 'home'] });
  broken(s.host);
  s.rules.useValues({ ...s.rules.values, global: { 'playtests.order': ['agent', 'home'] } });
  await s.launched();
  await s.launched();
  await s.takenOut();
  assert.equal((await s.run({ suites: [] })).verdict, 'passed');
  assert.equal(s.hosts.get('home').launches.length, 1, 'never the one that is out');

  // Its players never come, and its owner cancels while the gateway waits for them.
  s.players = () => 0;
  for (let i = 0; i < 3; i++) {
    const before = s.sessions ?? 0;
    const { run } = JSON.parse(textOf(await s.scripted.tools[0].handler({ project: 'harbor', suites: ['Duel'], async: true }, { intent: 'Check the duel', session: 's1' })));
    await s.until(() => s.sessions > before);
    assert.match(textOf(await s.scripted.tools[1].handler({ run, cancel: true }, { session: 's1' })), /"cancelled":"running"/);
    await s.until(() => s.scripted.runs.list().every((/** @type {*} */ r) => r.state !== 'running'));
    await s.scripted.idle();
  }
  assert.deepEqual(await s.pool('home'), { in: true });
});

test('a machine that opens places but never gets a multi-client test up is taken out, and comes back only once a server and two players come up there', async (t) => {
  // Room for one such test and nothing beside it: the check starts once the run's own copy has closed.
  const values = { 'testCopies.maxPerMachine': 3 };
  const s = await setup(t, { machines: ['agent', 'home'], values });
  s.rules.useValues({ ...s.rules.values, global: { 'playtests.order': ['agent', 'home'] } });
  s.players = (/** @type {string} */ m) => (m === 'agent' ? 1 : 2);
  assert.equal((await s.run({ suites: ['Duel'] })).verdict, 'untested');
  assert.equal(s.said().length, 0);
  const second = await s.run({ suites: ['Duel'] });
  assert.equal(second.verdict, 'untested');
  assert.match(JSON.stringify(second), /an empty place failed on 'agent' too, so this is put down to the machine, now out of the playtest pool/);
  const took = s.said().find((/** @type {*} */ d) => /^Took /.test(d.summary));
  assert.match(took.summary, /^Took agent label out of the playtest pool: 2 multiplayer tests in a row did not get their server and every player up there .* an empty place failed there too \(1 of 2 players joined/);
  assert.equal((await s.run({ suites: ['Duel'] })).verdict, 'passed', 'the other machine took it');

  // Its later trials ask the same of it, also after a restart: a solo Play would pass here.
  await s.until(() => s.said().some((/** @type {*} */ d) => /stays out of the playtest pool: its trial failed \(1 of 2 players joined/.test(d.summary)));
  assert.ok(s.trialSessions >= 2, 'the check, then a later trial');
  assert.deepEqual(s.plays.filter((/** @type {*} */ [m]) => m === 'agent'), [], 'never a solo Play');
  s.scripted.stop();
  const again = await setup(t, { machines: ['agent', 'home'], values, dataDir: s.dataDir });
  again.scripted.start();
  assert.equal((await again.pool('agent')).in, false);
  await again.until(() => !again.scripted.machineHealth.outOf('agent'));
  assert.equal(again.trialSessions, 1);
  assert.match(again.said().at(-1).summary, /^agent label takes playtests again: it got a server and 2 players up in an empty place$/);
  assert.equal(again.tc.copies.list().length, 0, 'the trial closed its copy');
});

test('one broken game whose multi-client tests never come up leaves healthy machines in the pool', async (t) => {
  const machines = ['agent', 'home', 'igloo'];
  const s = await setup(t, { machines, values: { 'testCopies.maxPerMachine': 3 } });
  s.players = (/** @type {string} */ _m, /** @type {boolean} */ trial) => (trial ? 2 : 1);
  for (const m of machines) {
    s.rules.useValues({ ...s.rules.values, global: { 'playtests.order': [m, ...machines.filter((x) => x !== m)] } });
    assert.equal((await s.run({ suites: ['Duel'] })).verdict, 'untested');
    const second = await s.run({ suites: ['Duel'] });
    assert.equal(second.verdict, 'untested');
    assert.match(JSON.stringify(second), new RegExp(`'${m}' then got a server and 2 players up in an empty place, so this is put down to the game's multiplayer test, not the machine`));
    assert.deepEqual(await s.pool(m), { in: true }, m);
  }
  assert.equal(s.said().filter((/** @type {*} */ d) => /^Took /.test(d.summary)).length, 0);
});

test('a multi-client check with no room for its server and players is pending, and says so; it runs once there is', async (t) => {
  const s = await setup(t, { values: { 'testCopies.maxPerMachine': 3 } });
  s.players = (/** @type {string} */ _m, /** @type {boolean} */ trial) => (trial ? 2 : 1);
  await s.run({ suites: ['Duel'] });
  // One more Studio there as the second test starts: room for a copy, not for a server and two players.
  /** @type {number|null} */
  let stray = null;
  const { players } = s;
  s.players = (/** @type {string} */ m, /** @type {boolean} */ trial) => { stray ??= s.host.addProcess({ file: `${s.host.placesDir}/hollow-game-20261204-120000.v3.rbxl` }); return players(m, trial); };
  const second = await s.run({ suites: ['Duel'] });
  assert.match(JSON.stringify(second), /whether 'agent' or the game's multiplayer test is at fault is not known yet/);
  const pool = await s.pool('agent');
  assert.equal(pool.checking, true);
  assert.match(s.scripted.machineHealth.outOf('agent').when, /^its trial is pending: /);
  assert.equal(s.trialSessions, 0);
  s.host.processes.delete(stray);
  await s.until(() => !s.scripted.machineHealth.outOf('agent'));
  assert.equal(s.trialSessions, 1);
  assert.match(s.said().at(-1).summary, /^agent label stays in the playtest pool: it got a server and 2 players up in an empty place, so its last failure is put down to the game's multiplayer test \(2 multiplayer tests in a row/);
});

test('a run waits for its copy as long as the launch may take: one that connects after 150 s is tested, on a machine that stays in the pool', async (t) => {
  const s = await setup(t);
  s.host.plan.connectAfterMs = 150_000;
  for (let i = 0; i < 3; i++) {
    const r = await s.run({ suites: [], unit: true });
    assert.equal(r.verdict, 'passed', JSON.stringify(r));
  }
  assert.equal(s.host.launches.length, 3, 'one Studio each');
  assert.equal(s.tc.copies.openCount('agent'), 0, 'each closed by its run');
  assert.deepEqual(await s.pool('agent'), { in: true });
});

test('a launch that never connects still ends its run at the launch limit, with the reason, and gives its room to the next in line', async (t) => {
  const s = await setup(t, { values: { 'testCopies.maxPerMachine': 1 } });
  broken(s.host);
  const at = s.clock.now();
  const first = s.run({ suites: [], unit: true });
  await s.until(() => s.host.launches.length === 1);
  const launched = s.host.launches[0].at;
  const next = s.run({ suites: [], unit: true });
  const r = await first;
  assert.equal(r.verdict, 'untested', JSON.stringify(r));
  assert.match(r.reason, /could not open a test copy: .* never connected to Studio MCP \(not listed in MCP 180s after it started; the gateway closed it/);
  const waited = s.scripted.runs.list().find((/** @type {*} */ x) => x.id === r.run).seconds * 1000 - (launched - at);
  assert.ok(waited >= STUDIO_LAUNCH_CONNECT_TIMEOUT_MS && waited < STUDIO_LAUNCH_CONNECT_TIMEOUT_MS + MINUTE, `gave up ${waited} ms after the launch`);
  // The machine opens copies again: the one that waited behind it has its turn.
  fixed(s.host);
  const n = await next;
  assert.equal(n.verdict, 'passed', JSON.stringify(n));
  assert.equal(s.tc.copies.waitingForRoom(), 0);
  assert.equal(s.tc.copies.openCount('agent'), 0);
});

test('gateway_status shows how long a machine\'s last test copies took to open, newest first, and which had not connected', async (t) => {
  const s = await setup(t, { machines: ['agent', 'home'] });
  const row = async (/** @type {string} */ m) => JSON.parse(textOf(await s.status.tools.find((/** @type {*} */ x) => x.name === 'gateway_status').handler({}, {}))).machines.find((/** @type {*} */ x) => x.name === m);
  assert.equal((await row('agent')).recentCopyOpenings, undefined, 'none yet');
  for (const seconds of [150, 20, 30, 40, 60, 90]) {
    s.host.plan.connectAfterMs = seconds * 1000;
    assert.equal((await s.run({ suites: [], unit: true })).verdict, 'passed');
    await s.clock.sleep(MINUTE);
  }
  const { recentCopyOpenings: rows } = await row('agent');
  assert.deepEqual(rows.map((/** @type {*} */ r) => [r.connected, r.seconds]), [[true, 90], [true, 60], [true, 40], [true, 30], [true, 20]], 'the last five');
  assert.ok(rows.every((/** @type {*} */ r, /** @type {number} */ i) => !i || r.at < rows[i - 1].at));
  assert.equal((await row('home')).recentCopyOpenings, undefined, 'each machine its own');
  broken(s.host);
  await s.run({ suites: [], unit: true });
  assert.equal((await row('agent')).recentCopyOpenings[0].connected, false);
  // A refusal started nothing.
  fixed(s.host);
  const before = (await row('agent')).recentCopyOpenings;
  s.signIn.watch.problemNow = async () => ({ state: 'signed_out', message: 'signed out' });
  await s.open({ machine: 'agent' });
  assert.deepEqual((await row('agent')).recentCopyOpenings, before);
});

test('a trial waits as long: a machine that is only slow comes back', async (t) => {
  const s = await setup(t);
  broken(s.host);
  await s.launched();
  await s.launched();
  await s.takenOut();
  s.host.plan.connectAfterMs = 150_000;
  await s.until(() => !s.scripted.machineHealth.outOf('agent'));
  assert.match(s.said().at(-1).summary, /takes playtests again/);
});

test('a run cancelled while its copy still starts answers at once, and the copy closes as soon as it connects', async (t) => {
  const s = await setup(t);
  s.host.plan.connectAfterMs = 150_000;
  const started = JSON.parse(textOf(await s.scripted.tools[0].handler({ project: 'harbor', suites: [], unit: true, async: true }, { intent: 'Check the round', session: 'mine' })));
  await s.until(() => s.host.launches.length === 1);
  const at = s.clock.now();
  const result = s.scripted.tools.find((/** @type {*} */ x) => x.name === 'playtest_result');
  await result.handler({ run: started.run, cancel: true }, { intent: 'Not needed', session: 'mine' });
  await s.until(() => s.scripted.runs.list().find((/** @type {*} */ r) => r.id === started.run).state !== 'running');
  assert.ok(s.clock.now() - at < MINUTE, `ended after ${s.clock.now() - at} ms`);
  await s.until(() => !s.launch.launcher.summary().active.length);
  await s.until(() => s.tc.copies.openCount('agent') === 0);
  assert.ok(s.clock.now() - at < 4 * MINUTE, 'closed as it connected, not by the sweep of unused copies');
  assert.deepEqual(s.plays, [], 'nothing was played in it');
});

test('a run cancelled while its copy opens in an empty Studio kept open answers at once, and the copy closes once it is open', async (t) => {
  const s = await setup(t, { values: { 'testCopies.keepStudioOpen': true } });
  // Studio takes the file and is slow to open it.
  let asked = 0;
  /** @type {() => void} */
  let open = () => {};
  const slow = new Promise((resolve) => { open = () => resolve(undefined); });
  let kept = { pid: 0 };
  s.studios.onOpenInStartPage = async (/** @type {string} */ fullId, /** @type {*} */ spec) => {
    asked++;
    await slow;
    s.studios.remove(fullId);
    s.host.windowPids.set('opened', kept.pid);
    s.host.processes.get(kept.pid).title = `${spec.file} - Roblox Studio`;
    s.studios.add('agent', { id: 'opened', name: path.basename(spec.file) });
    return { supported: true, ok: true, target_studio_id: 'agent:opened' };
  };
  // One run leaves an empty Studio waiting on its home screen.
  assert.equal((await s.run({ suites: [], unit: true })).verdict, 'passed');
  await s.clock.sleep(MINUTE);
  await s.until(() => s.tc.copies.warmWindows().length === 1);
  [kept] = s.tc.copies.warmWindows();
  const plays = s.plays.length;
  const started = JSON.parse(textOf(await s.scripted.tools[0].handler({ project: 'harbor', suites: [], unit: true, async: true }, { intent: 'Check the round', session: 'mine' })));
  await s.until(() => asked === 1);
  const result = s.scripted.tools.find((/** @type {*} */ x) => x.name === 'playtest_result');
  const answer = JSON.parse(textOf(await result.handler({ run: started.run, cancel: true }, { intent: 'Not needed', session: 'mine' })));
  assert.equal(answer.cancelled, 'opening');
  await s.until(() => s.scripted.runs.list().find((/** @type {*} */ r) => r.id === started.run).state !== 'running');
  assert.equal(s.tc.copies.openCount('agent'), 1, 'its room is held while Studio still opens it');
  assert.equal(s.host.stops.some((/** @type {*} */ x) => x.pid === kept.pid), false);
  open();
  await s.until(() => s.tc.copies.openCount('agent') === 0);
  assert.ok(s.host.stops.some((/** @type {*} */ x) => x.pid === kept.pid), 'closed once it was open');
  assert.equal(s.plays.length, plays, 'nothing was played in it');
  // The next run is not held up by it.
  assert.equal((await s.run({ suites: [], unit: true })).verdict, 'passed');
});

test('a run cancelled while it waits for room never opens a copy', async (t) => {
  const s = await setup(t, { values: { 'testCopies.maxPerMachine': 1 } });
  const mine = await s.open();
  const launches = s.host.launches.length;
  const started = JSON.parse(textOf(await s.scripted.tools[0].handler({ project: 'harbor', suites: [], unit: true, async: true }, { intent: 'Check the round', session: 'mine' })));
  const result = s.scripted.tools.find((/** @type {*} */ x) => x.name === 'playtest_result');
  await result.handler({ run: started.run, cancel: true }, { intent: 'Not needed', session: 'mine' });
  await s.until(() => s.scripted.runs.list().find((/** @type {*} */ r) => r.id === started.run).state !== 'running');
  await s.launch.closer.close({ target_studio_id: mine.opened.target_studio_id });
  await s.clock.sleep(5 * MINUTE);
  assert.equal(s.host.launches.length, launches);
  assert.equal(s.tc.copies.waitingForRoom(), 0);
});

test('what says nothing about the machine is never counted: a refusal, a signed-out Studio, a launch of the user’s own, the game', async (t) => {
  const s = await setup(t);
  const settled = s.scripted.machineHealth?.launchSettled;
  assert.ok(settled);
  const failed = { machine: 'agent', testCopy: true, launched: true, outcome: 'failed', message: 'x' };
  for (const more of [{ signedOut: true }, { byUser: true }, { testCopy: false }, { outcome: 'closed' }]) {
    for (let i = 0; i < 3; i++) settled({ ...failed, ...more });
  }
  assert.equal(s.said().length, 0);
  // One that worked starts the count again.
  settled(failed);
  settled({ ...failed, outcome: 'connected' });
  settled(failed);
  assert.equal(s.said().length, 0);
  // Stopping: launches cut off by it are its own doing.
  await s.scripted.stop();
  settled(failed);
  assert.equal(s.said().length, 0);
});

test('a trial respects the copy limit, an update that waits and the gap between Studio starts, and is waited for while it runs', async (t) => {
  const s = await setup(t, { values: { 'testCopies.maxPerMachine': 1 } });
  broken(s.host);
  await s.launched();
  await s.launched();
  await s.takenOut();
  fixed(s.host);
  // An update waits: no trial starts.
  s.updating = true;
  const launches = s.host.launches.length;
  let since = s.clock.now();
  await s.until(() => s.clock.now() - since > 10 * MINUTE);
  assert.equal(s.host.launches.length, launches);
  // A Studio takes the machine's one place: none either, and the machine is no worse for it.
  s.updating = false;
  const stray = s.host.addProcess({ file: `${s.host.placesDir}/hollow-game-20261204-120000.v3.rbxl` });
  since = s.clock.now();
  await s.until(() => s.clock.now() - since > 10 * MINUTE);
  assert.equal(s.host.launches.length, launches);
  assert.equal((await s.pool('agent')).failedTrials, 1, 'the check only');

  s.host.processes.delete(stray);
  await s.until(() => s.scripted.machineHealth.trialOn('agent') !== null && s.host.launches.length > launches);
  assert.match(s.scripted.detached().join(), /Playtest trial of agent label/, 'an update that comes now waits for it');
  await s.until(() => s.said().at(-1).action === 'other');
  assert.deepEqual(s.scripted.detached(), []);
  const next = await s.open();
  assert.equal(next.ok, true);
  const [a, b] = s.host.launches.slice(-2);
  assert.ok(b.at - a.at >= 15_000);
});

test('a trial an update held back runs soon after it, however long the gap had grown', async (t) => {
  const s = await setup(t);
  broken(s.host);
  await s.launched();
  await s.launched();
  await s.takenOut();
  const outOf = () => s.scripted.machineHealth.outOf('agent');
  await s.until(() => outOf().failedTrials === 5);
  s.updating = true;
  let since = s.clock.now();
  await s.until(() => s.clock.now() - since > 60 * MINUTE);
  const launches = s.host.launches.length;
  fixed(s.host);
  s.updating = false;
  since = s.clock.now();
  await s.until(() => s.host.launches.length > launches);
  assert.ok(s.host.launches.at(-1).at - since <= MINUTE, 'not a whole gap later');
  await s.until(() => outOf() === null);
});

test('while runs wait for a machine, one that is out is tried again within ten minutes of its last trial, not an hour', async (t) => {
  const s = await setup(t);
  broken(s.host);
  await s.launched();
  await s.launched();
  await s.takenOut();
  const outOf = () => s.scripted.machineHealth.outOf('agent');
  const gap = () => Date.parse(outOf().nextTrialAt) - s.clock.now();
  await s.until(() => outOf().failedTrials === 7 && !outOf().trialRunning);
  assert.ok(gap() > 30 * MINUTE, 'nobody waits: up to an hour');
  await s.scripted.tools[0].handler({ project: 'harbor', suites: [], async: true }, { intent: 'Check the round' });
  await s.until(() => s.scripted.summary().inLine === 1);
  await s.until(() => outOf().trialRunning || gap() <= 10 * MINUTE);
  // Counted from here: the fake clock ran on while the run's files were really copied, so trials may have passed meanwhile.
  const before = outOf().failedTrials;
  await s.until(() => outOf().failedTrials > before && !outOf().trialRunning);
  assert.ok(gap() <= 10 * MINUTE, 'nor does the gap grow past it');
  fixed(s.host);
  await s.until(() => s.scripted.runs.list()[0].state !== 'running');
  assert.equal(s.scripted.runs.list()[0].state, 'passed');
});

test('the setting off puts a machine straight back and counts nothing; it stays out across a restart while it is on', async (t) => {
  const s = await setup(t);
  broken(s.host);
  await s.launched();
  await s.launched();
  await s.takenOut();
  assert.equal((await s.pool('agent')).in, false);
  s.scripted.stop();

  const again = await setup(t, { dataDir: s.dataDir });
  again.scripted.start();
  assert.equal((await again.pool('agent')).in, false, 'a restart proves nothing');
  const values = again.rules.values.machines.agent;
  again.rules.useValues({ machines: { agent: { ...values, [RULE]: false } } });
  assert.deepEqual(await again.pool('agent'), { in: true });
  assert.match(again.said().at(-1).summary, /takes playtests again: taking failing machines out was turned off/);
  broken(again.host);
  await again.launched();
  await again.launched();
  await again.launched();
  assert.deepEqual(await again.pool('agent'), { in: true });
});

test('a run that waits for a trial stays in line while an update waits, and is not waited for: no trial starts until it has gone', async (t) => {
  const s = await setup(t);
  broken(s.host);
  await s.launched();
  await s.launched();
  await s.takenOut();
  await s.scripted.tools[0].handler({ project: 'harbor', suites: [], async: true }, { intent: 'Check the round' });
  s.updating = 'drain';
  s.scripted.updateHeld();
  await s.until(() => !s.scripted.detached().length);
  assert.equal(s.scripted.runs.list()[0].state, 'running');
  assert.equal(s.scripted.summary().inLine, 1);
});
