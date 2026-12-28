// playtests.takeOutFailingMachines: a machine that fails twice in a row to open and connect a test copy, or to bring up
// a whole multi-client test, takes no playtests until a trial passes there. The real launcher, test copies, router pick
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
import { createFeature as createStatus } from '../src/features/status/index.js';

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
  const s = /** @type {*} */ ({ ...w, updating: false, players: () => 2, plays: [] });
  const project = repo(w.dataDir);
  const common = /** @type {*} */ ({ ...w, now: w.clock.now, ...(dataDir ? { dataDir } : {}) });
  const fetch = async (/** @type {*} */ url) => (String(url).startsWith('https://cdn.test/')
    ? new Response(Buffer.from('<roblox place bytes, long enough>'))
    : new Response(JSON.stringify({ location: 'https://cdn.test/place' }), { status: 200, headers: { 'content-type': 'application/json' } }));
  s.signIn = createSignIn({ ...common, deps: { placeHost: w.placeHost } });
  s.launch = createLaunch({ ...common, deps: {
    placeHost: w.placeHost, studios: w.studios, signIn: s.signIn.watch, sleep: w.clock.sleep, findUniverse: async (/** @type {*} */ id) => id,
    onLaunchSettled: (/** @type {*} */ r) => s.scripted.machineHealth?.launchSettled(r),
  } });
  s.tc = createTestCopies({ ...common, deps: { launch: s.launch, signIn: s.signIn.watch, projects: { find: () => ({ project }), list: () => [project] }, sleep: w.clock.sleep, fetch, credentials: () => ({ apiKey: 'KEY' }), gitState: async () => null } });
  const forward = async (/** @type {string} */ name, /** @type {*} */ { target_studio_id: target, code = '' }) => {
    const machine = target.split(':')[0];
    const host = /** @type {*} */ (w.hosts.get(machine));
    if (code.includes('ExecuteMultiplayerTestAsync')) {
      s.sessions = (s.sessions ?? 0) + 1;
      const pid = host.windowPids.get(target.split(':')[1]);
      host.addPlayTest(pid, s.players(machine));
      return text('STARTED');
    }
    if (code.includes('"WAITING"')) {
      for (const p of [...host.parents.keys()]) host.processes.delete(p);
      if (s.players(machine) < 2) return text({ Ok: false, Cases: [{ Suite: '(harness)', Case: '(run)', Status: 'fail', Message: 'the test ended without a report' }] });
      return text({ Ok: true, Cases: [{ Suite: 'Duel', Case: 'sees the other player', Status: 'pass', Checks: 1 }] });
    }
    if (code.includes('"CLEAN "')) return text('CLEAN 1');
    if (code.includes('Instance.new("ModuleScript")')) return text('OK 5 PlayTest PlayTest');
    if (code.includes('UNITS_NOT_STARTED')) return text({ Ok: true, Cases: [{ Suite: 'Math', Case: 'adds', Status: 'pass', Checks: 1 }] });
    if (code.includes('RunUnits')) return text('STARTED');
    return text('ACKED');
  };
  s.scripted = createScripted({ ...common, deps: {
    testCopies: s.tc, forward, sleep: w.clock.sleep, git: async () => null, projects: { find: () => ({ project }), list: () => [project] },
    closeStudio: (/** @type {*} */ a) => s.launch.closer.close(a), updatePending: () => s.updating, updateEndsQueued: () => s.updating === true,
    playtests: { tools: [
      { name: 'wait_for_playtest', handler: async () => text({ status: 'granted', ticket: 'pt_1' }) },
      { name: 'start_stop_play', handler: async (/** @type {*} */ a) => { s.plays.push([a.target_studio_id.split(':')[0], a.is_start]); return s.playFails ? text('Studio said no', true) : text('READY'); } },
    ] },
  } });
  w.router.use({ hooks: { outOfPool: (/** @type {string} */ m) => s.scripted.machineHealth?.outOf(m) ?? null } });
  s.status = createStatus({ ...common, deps: { scripted: s.scripted } });
  s.host = w.hosts.get(machines[0]);
  s.open = async (/** @type {*} */ args = {}) => (await s.tc.tools[0].handler({ project: 'harbor', ...args }, { intent: 'A copy by hand' })).structuredContent;
  s.run = async (/** @type {*} */ args) => JSON.parse(textOf(await s.scripted.tools[0].handler({ project: 'harbor', async: false, ...args }, { intent: 'Check the round' })));
  s.said = () => w.decisions().filter((d) => d.rule === RULE);
  s.pool = (/** @type {string} */ m) => s.status.tools.find((/** @type {*} */ x) => x.name === 'gateway_status').handler({}, {}).then((/** @type {*} */ r) => JSON.parse(textOf(r)).machines.find((/** @type {*} */ x) => x.name === m).playtestPool);
  /** Lets background work run until cond holds. */
  s.until = async (/** @type {() => boolean} */ cond) => { for (let i = 0; i < 200_000 && !cond(); i++) await new Promise((r) => setImmediate(r)); assert.ok(cond(), 'in time'); };
  /** One copy opened by hand, until its launch has settled either way. */
  s.launched = async () => { await s.open(); await s.until(() => !s.launch.launcher.summary().active.length); };
  t.after(() => s.scripted.stop());
  return s;
}
/** A machine's Studios never connect, or do again. */
const broken = (/** @type {*} */ host) => { host.plan.connectAfterMs = null; };
const fixed = (/** @type {*} */ host) => { host.plan.connectAfterMs = 0; };

test('two copies in a row that never connect take a machine out; it is back only after a trial opens, connects, plays and stops there', async (t) => {
  const s = await setup(t);
  broken(s.host);
  await s.launched();
  assert.equal(s.said().length, 0, 'one failure is chance');
  await s.launched();
  const [taken] = s.said();
  assert.equal(taken.action, 'hold');
  assert.match(taken.summary, /^Took agent label out of the playtest pool: 2 test copies in a row did not open and connect there \(.+\); its first trial is at \d\d:\d\dZ$/);
  const pool = await s.pool('agent');
  assert.equal(pool.in, false);
  assert.match(pool.why, /2 test copies in a row/);
  assert.equal(Date.parse(pool.nextTrialAt) - Date.parse(pool.since), 2 * MINUTE);

  // Trials fail while it is broken, each after a longer gap.
  await s.until(() => s.said().length >= 4);
  const at = s.host.launches.map((/** @type {*} */ l) => l.at);
  const gaps = s.said().slice(1, 4).map((/** @type {*} */ d) => d.detail.failedTrials);
  assert.deepEqual(gaps, [1, 2, 3]);
  assert.ok(at[3] - at[2] >= 4 * MINUTE && at[4] - at[3] >= 8 * MINUTE, 'the gaps grow');
  const refused = await s.open({ machine: 'agent' });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /'agent' is out of the playtest pool: 2 test copies in a row .* once a trial passes there/);

  fixed(s.host);
  await s.until(() => s.said().at(-1).action === 'other');
  assert.match(s.said().at(-1).summary, /^agent label takes playtests again: its trial copy opened, connected, played and stopped$/);
  assert.deepEqual(s.plays, [['agent', true], ['agent', false]]);
  assert.match(s.host.launches.at(-1).spec.file, /playtest-trial-\d{8}-\d{6}\.v3\.rbxlx$/, 'an empty place, no game of anybody’s');
  assert.equal(s.tc.copies.list().length, 0, 'the trial closed its copy');
  assert.deepEqual(await s.pool('agent'), { in: true });
  assert.equal((await s.open()).ok, true);
});

test('Play that does not start fails a trial too', async (t) => {
  const s = await setup(t);
  broken(s.host);
  s.playFails = true;
  await s.launched();
  await s.launched();
  fixed(s.host);
  await s.until(() => s.said().length >= 2);
  assert.match(s.said()[1].summary, /stays out of the playtest pool: its trial failed \(Play did not start: Studio said no\)/);
  assert.equal(s.tc.copies.list().length, 0);
});

test('with every machine out, runs wait, say why, and go on once one is back', async (t) => {
  const s = await setup(t);
  broken(s.host);
  await s.launched();
  await s.launched();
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

test('two multi-client tests in a row without every player take a machine out, though its copies open', async (t) => {
  const s = await setup(t, { machines: ['agent', 'home'], values: { 'testCopies.maxPerMachine': 4 } });
  s.rules.useValues({ ...s.rules.values, global: { 'playtests.order': ['agent', 'home'] } });
  s.players = (/** @type {string} */ m) => (m === 'agent' ? 1 : 2);
  assert.equal((await s.run({ suites: ['Duel'] })).verdict, 'untested');
  assert.equal(s.said().length, 0);
  assert.equal((await s.run({ suites: ['Duel'] })).verdict, 'untested');
  assert.match(s.said()[0].summary, /^Took agent label out of the playtest pool: 2 multiplayer tests in a row did not get their server and every player up there/);
  assert.equal((await s.run({ suites: ['Duel'] })).verdict, 'passed', 'the other machine took it');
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
  assert.equal((await s.pool('agent')).failedTrials, 0);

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

test('the setting off puts a machine straight back and counts nothing; it stays out across a restart while it is on', async (t) => {
  const s = await setup(t);
  broken(s.host);
  await s.launched();
  await s.launched();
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

test('an update ends runs that wait for a trial, a draining one too: no trial starts until it has gone', async (t) => {
  const s = await setup(t);
  broken(s.host);
  await s.launched();
  await s.launched();
  await s.scripted.tools[0].handler({ project: 'harbor', suites: [], async: true }, { intent: 'Check the round' });
  s.updating = 'drain';
  s.scripted.updateHeld();
  await s.until(() => s.scripted.runs.list()[0].state !== 'running');
  assert.equal(s.scripted.runs.list()[0].state, 'untested');
});
