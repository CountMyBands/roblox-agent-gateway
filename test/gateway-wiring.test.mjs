// The features wired in last, through the whole gateway (real router, MCP
// endpoint and dashboard API, mock Studio MCP servers): rojo_connect's
// exclusive lease and the dashboard's Rojo routes and picker, gateway_status
// in observe mode, run_playtest recording a test run that /api/playtests
// shows, and the router honouring a gateway tool's own per-call time limit.
// Rojo runs on fake processes with no plugin API (test/helpers.mjs testDeps),
// so nothing binds ROJO_MANAGER_PORT or starts a real Rojo; nothing reaches a
// real machine, Studio, Roblox or the network.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mockMachine, sleep, startGateway, textOf, tmpDir } from './helpers.mjs';
import { HEALTH_ASKED_TIMEOUT_MARGIN_MS, HEALTH_FORWARD_TIMEOUT_MAX_MS } from '../src/constants/health.js';
import { PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS, PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS } from '../src/constants/playtests.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { ROJO_CONNECT_CALL_MARGIN_SECONDS, ROJO_FIRST_SYNC_SECONDS } from '../src/constants/rojo.js';

/** @type {Awaited<ReturnType<typeof startGateway>>} */
let g;
/** The Rojo project's id, once added through the API. */
let projectId;
/** @type {{tool: string, timeoutMs: number, code: string}[]} every call the gateway sent each machine */
const sent = { win: [], agent: [] };
const closed = [];

/** A repo with a Rojo project file and the Framework PlayTest harness, one unit and one suite. */
function gameRepo() {
  const root = fs.mkdtempSync(path.join(tmpDir(), 'game-'));
  const server = path.join(root, 'src/Common/Server/Services/Core/PlayTest');
  const client = path.join(root, 'src/Common/Client/Controllers/Core/PlayTest');
  for (const dir of [path.join(server, 'Units'), path.join(server, 'Suites'), client]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(server, 'Service.lua'), 'return {}');
  fs.writeFileSync(path.join(client, 'Controller.lua'), 'return {}');
  fs.writeFileSync(path.join(client, 'Runner.lua'), 'return {}');
  fs.writeFileSync(path.join(server, 'Units', 'Math.lua'), 'return {}');
  fs.writeFileSync(path.join(server, 'Suites', 'Round.lua'), 'return {}');
  const file = path.join(root, 'default.project.json');
  fs.writeFileSync(file, JSON.stringify({ name: 'Game', servePlaceIds: [555], tree: { $className: 'DataModel' } }));
  return file;
}

before(async () => {
  g = await startGateway([
    mockMachine('win', { MOCK_STUDIOS: JSON.stringify([{ id: 'alex', name: 'Game' }, { id: 'other', name: 'Game (2)' }, { id: 'slow', name: 'Slow' }]), MOCK_ROJO: '1' }),
    mockMachine('agent', { MOCK_STUDIOS: JSON.stringify([{ id: 'copy', name: 'Game copy' }]), MOCK_HARNESS: '1' }),
  ], {
    mode: 'full',
    values: [{ rule: 'machines.mode', scope: 'machine', target: 'agent', value: 'both' }],
    deps: {
      features: {
        playtests: { sleep: async () => {} },
        // run_playtest's copy: opened and closed by fakes; everything else (Rojo projects, the queue, Play, execute_luau) is the gateway's own.
        scripted: {
          testCopies: { copies: { open: async (args) => ({ ok: true, purpose: args.purpose, opened: { ok: true, status: 'connected', target_studio_id: 'agent:copy' } }) } },
          closeStudio: async (args) => { closed.push(args.target_studio_id); return { ok: true, closed: true }; },
          sleep: async () => {},
        },
      },
    },
  });
  // Record what reaches each machine, and with which time limit.
  for (const id of ['win', 'agent']) {
    const b = g.gw.backends.get(id);
    const call = b.call.bind(b);
    b.call = (tool, args, timeoutMs) => { sent[id].push({ tool, timeoutMs, code: String(args?.code ?? '') }); return call(tool, args, timeoutMs); };
  }
  const added = await g.api('POST', '/rojo/projects', { projectPath: gameRepo(), start: true });
  assert.equal(added.status, 201, added.text);
  projectId = added.body.project.id;
  await g.call('list_roblox_studios', {});
});
after(async () => { await g?.close(); });

const json = (result) => JSON.parse(textOf(result));
const decisions = async (reason) => (await g.activity()).filter((e) => e.kind === 'decision' && (e.rule === reason || e.constant === reason));

test('the Rojo tools are listed and the projects come from the Rojo feature (open_test_copy and run_playtest find them)', async () => {
  const names = (await g.client.listTools()).tools.map((t) => t.name);
  for (const own of ['rojo_projects', 'rojo_project', 'rojo_connect', 'gateway_status', 'gateway_restart', 'run_playtest']) assert.ok(names.includes(own), `${own} is listed`);
  const listed = json(await g.call('rojo_projects', {}));
  assert.deepEqual(listed.projects.map((p) => [p.id, p.name]), [[projectId, 'Game']]);
  assert.equal(listed.rojo, 'rojo-fake', 'tests never start a real Rojo');
  assert.equal(g.gw.features.rojo.manager, null, 'no plugin API in tests: nothing binds ROJO_MANAGER_PORT');
  assert.deepEqual(g.gw.features.rojo.projects.find('Game').project.id, projectId);
  assert.deepEqual(g.gw.features.rojo.projects.list(), [{ id: projectId, name: 'Game', host: null, folderPath: g.gw.features.rojo.servers.list()[0].folderPath, placeIds: [555] }]);
});

test('rojo_connect: one window at a time; a second window is refused naming the holder, and agents never take over from Alex\'s own Studio', async (t) => {
  // win:other counts as a window the gateway launched (open_place): the
  // gateway's isGatewayWindow reads the launcher at call time.
  const launcher = g.gw.features.launch.launcher;
  const openedAs = launcher.openedAs;
  launcher.openedAs = (id) => (id === 'win:other' ? /** @type {*} */ ({ launched: true, targetStudioId: id }) : openedAs(id));
  t.after(() => { launcher.openedAs = openedAs; });

  const first = await g.call('rojo_connect', { target_studio_id: 'win:other', project: 'Game', intent: 'Sync Game into my window' });
  assert.equal(first.isError, false, textOf(first));
  assert.equal(json(first).ok, true);
  assert.deepEqual(g.gw.features.rojo.rojoProjectsOf('win:other'), [projectId]);
  const script = sent.win.filter((c) => c.tool === 'execute_luau').at(-1);
  assert.match(script.code, /local action = "connect"/);
  assert.equal(script.timeoutMs, (ROJO_FIRST_SYNC_SECONDS + ROJO_CONNECT_CALL_MARGIN_SECONDS) * 1000, 'the Studio call gets timeout_seconds + the margin, through router.forward');

  // A second window, without takeover: refused, naming the holder; nothing runs.
  let sentBefore = sent.win.length;
  const second = await g.call('rojo_connect', { target_studio_id: 'win:alex', project: 'Game', intent: 'Sync Game here too' });
  assert.equal(second.isError, true);
  assert.match(textOf(second), /already syncing to Studio Game \(2\) \(win:other\) on 'win'.*takeover: true.*\(fixed in code: rojo\.ROJO_CONNECT_EXCLUSIVE\)/s);
  assert.equal(sent.win.length, sentBefore, 'nothing ran');

  // takeover: true moves it from the gateway's window (disconnecting it first) into Alex's.
  const moved = await g.call('rojo_connect', { target_studio_id: 'win:alex', project: 'Game', takeover: true, intent: 'Sync Game into Alex\'s Studio' });
  assert.equal(moved.isError, false, textOf(moved));
  assert.deepEqual(json(moved).previous, { target_studio_id: 'win:other', disconnected: true });
  assert.deepEqual(g.gw.features.rojo.rojoProjectsOf('win:alex'), [projectId]);

  // Now Alex's own Studio holds it: agents can't take it, with or without takeover.
  sentBefore = sent.win.length;
  const takeover = await g.call('rojo_connect', { target_studio_id: 'win:other', project: 'Game', takeover: true, intent: 'Take the sync back' });
  assert.equal(takeover.isError, true);
  assert.match(textOf(takeover), /user's own Studio Game \(win:alex\) on 'win'.*even with takeover: true.*rojo\.ROJO_CONNECT_KEEP_USER_STUDIO/s);
  assert.equal(sent.win.length, sentBefore, 'nothing ran in either window');
  assert.deepEqual(g.gw.features.rojo.rojoProjectsOf('win:alex'), [projectId], 'Alex\'s window keeps it');
  assert.equal((await decisions('rojo.ROJO_CONNECT_KEEP_USER_STUDIO')).at(-1).detail.takeoverAsked, true);

  // The Devices map and the Studio list show who syncs what.
  const map = await g.api('GET', '/devices-map');
  const entry = map.body.rojo.find((r) => r.project === projectId);
  assert.equal(entry.holder.studioId ?? entry.holder.target_studio_id, 'win:alex');
  assert.equal(entry.name, 'Game');
  assert.deepEqual(map.body.studios.find((s) => s.id === 'win:alex').rojo, [projectId]);
});

test('/api/rojo: the picker moves the sync between Alex\'s windows; devices may read but not move; errors map to 404/403/400', async () => {
  const picker = await g.api('GET', `/rojo/projects/${projectId}/windows`);
  assert.equal(picker.status, 200, picker.text);
  assert.equal(picker.body.holder.target_studio_id, 'win:alex');
  assert.equal(picker.body.holder.userStudio, true);
  assert.equal(picker.body.windows[0].target_studio_id, 'win:alex', 'the holder first');
  const other = picker.body.windows.find((w) => w.target_studio_id === 'win:other');
  assert.deepEqual([other.kind, other.allowed], ['user', true]);
  const mac = picker.body.windows.find((w) => w.target_studio_id === 'agent:copy');
  // Off the hub a Studio may sync too (rojo.maySync auto, Alex 2026-12-07: no pickOnly); this mock Mac is not reached
  // over SSH, so no link reaches it.
  assert.deepEqual([mac.allowed, mac.pickOnly, mac.reason], [false, undefined, 'rojo.ROJO_LINKS_PREFERENCE']);

  const device = (await g.api('POST', '/devices/agent/tokens')).body.token;
  assert.equal((await g.api('GET', '/rojo/projects', undefined, { as: device })).status, 200, 'a device may read the projects');
  const refused = await g.api('POST', `/rojo/projects/${projectId}/sync`, { action: 'move', target_studio_id: 'win:other' }, { as: device });
  assert.equal(refused.status, 403);
  assert.equal((await g.api('POST', `/rojo/projects/${projectId}/sync`, { action: 'move' }, { as: null })).status, 401);

  const moved = await g.api('POST', `/rojo/projects/${projectId}/sync`, { action: 'move', target_studio_id: 'win:other' });
  assert.equal(moved.status, 200, moved.text);
  assert.equal(moved.body.ok, true);
  assert.deepEqual(moved.body.previous, { target_studio_id: 'win:alex', disconnected: true });
  assert.equal(moved.body.holder.target_studio_id, 'win:other');
  assert.deepEqual(g.gw.features.rojo.rojoProjectsOf('win:other'), [projectId]);
  assert.deepEqual(g.gw.features.rojo.rojoProjectsOf('win:alex'), []);
  assert.ok((await decisions('rojo.ROJO_CONNECT_TAKEOVER')).some((d) => d.detail.previousId === 'win:alex'), 'a move is a takeover Decision');
  const map = await g.api('GET', '/devices-map');
  const holder = map.body.rojo.find((r) => r.project === projectId).holder;
  assert.equal(holder.studioId ?? holder.target_studio_id, 'win:other');

  const missing = await g.api('GET', '/rojo/projects/nope/windows');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.notFound, undefined, 'the marker is not sent');
  const bad = await g.api('POST', `/rojo/projects/${projectId}/sync`, { action: 'dance' });
  assert.equal(bad.status, 400);
  const notOnHub = await g.api('POST', `/rojo/projects/${projectId}/sync`, { action: 'move', target_studio_id: 'agent:copy' });
  assert.equal(notOnHub.status, 403);
  assert.equal(notOnHub.body.reason, 'rojo.ROJO_LINKS_PREFERENCE');
  const logs = await g.api('GET', `/rojo/projects/${projectId}/logs`);
  assert.equal(logs.status, 200);
  assert.ok(Array.isArray(logs.body.lines));
});

test('run_playtest: units in Edit with their own limit, suites in Play, and the run is listed in /api/playtests testRuns', async (t) => {
  // The faked copy counts as a window the gateway opened (PLAYTESTS_ONLY_GATEWAY_WINDOWS), as a real open_test_copy's does.
  const launcher = g.gw.features.launch.launcher;
  const openedAs = launcher.openedAs;
  launcher.openedAs = (id) => (id === 'agent:copy' ? /** @type {*} */ ({ launched: true, targetStudioId: id }) : openedAs(id));
  t.after(() => { launcher.openedAs = openedAs; });
  const r = await g.call('run_playtest', { project: 'Game', async: false, intent: 'Release check for Game' });
  const value = json(r);
  assert.equal(r.isError, false, textOf(r));
  assert.equal(value.ok, true);
  assert.deepEqual([value.units.passed, value.suites.passed], [1, 1]);
  await g.gw.features.scripted.idle(); // Play stops and the copy closes after the answer (10x plan E1)
  assert.deepEqual(closed, ['agent:copy']);
  const units = sent.agent.find((c) => c.tool === 'execute_luau' && c.code.includes('RunUnits'));
  const unitPoll = sent.agent.find((c) => c.tool === 'execute_luau' && c.code.includes('UNITS_NOT_STARTED'));
  assert.equal(units.timeoutMs, PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS, 'the unit start reached the machine with its own limit, not health.callTimeoutMs');
  assert.equal(unitPoll.timeoutMs, Math.min(PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS, HEALTH_FORWARD_TIMEOUT_MAX_MS), 'the poll that read the unit report may wait as long as the units still have, up to the longest any call may');
  assert.deepEqual(sent.agent.filter((c) => c.tool === 'start_stop_play').length, 2, 'Play started and stopped');

  const playtests = await g.api('GET', '/playtests');
  assert.equal(playtests.status, 200);
  const [run] = playtests.body.testRuns;
  assert.equal(run.state, 'passed');
  assert.equal(run.project, 'Game');
  assert.equal(run.label, 'run_playtest Game');
  assert.equal(run.intent, 'Release check for Game');
  assert.deepEqual(run.copies, ['agent:copy']);
  assert.deepEqual(run.games[0].units, { passed: 1, failed: 0, skipped: 0, known_red: 0 });
  assert.ok(playtests.body.timeline.some((e) => e.type === 'run-playtest'), 'the run\'s Activity is on the timeline');
});

test('gateway_status runs in observe mode (read-only), shows every part and never how a machine is reached; gateway_restart does not', async (t) => {
  g.gw.router.mode = 'observe';
  t.after(() => { g.gw.router.mode = 'full'; });
  const r = await g.call('gateway_status', {});
  assert.equal(r.isError, false, textOf(r));
  const status = json(r);
  assert.deepEqual(status.machines.map((m) => m.name), ['win', 'agent']);
  for (const m of status.machines) for (const key of ['command', 'args', 'env', 'pid']) assert.equal(m[key], undefined, `${m.name} hides ${key}`);
  for (const m of status.machines) assert.equal(typeof m.restarts, 'number', `${m.name} says how often it was restarted (v2's restarts, P28)`);
  assert.deepEqual({ ...status.runPlaytest, machines: undefined }, { running: 0, maxCopies: status.runPlaytest.machines.reduce((a, m) => a + m.slots, 0), runs: 0, inLine: 0, machines: undefined });
  for (const m of status.runPlaytest.machines) assert.deepEqual(m, { machine: m.machine, running: 0, slots: Number(createRegistry().get('testCopies.maxPerMachine', { machine: m.machine })) });
  assert.ok(Array.isArray(status.testCopies));
  assert.ok(status.signIn && typeof status.signIn === 'object');
  assert.ok('playtests' in status && 'launches' in status && 'transfer' in status);
  assert.equal(status.assets.pending, 0);

  const restart = await g.call('gateway_restart', { backend: 'agent', intent: 'Restart the Mac' });
  assert.equal(restart.isError, true);
  assert.match(textOf(restart), /tools\.GATEWAY_MODE/);
  assert.equal(g.gw.backends.get('agent').state, 'connected', 'nothing was restarted');
});

test('router.forward honours a per-call timeoutMs, capped at HEALTH_FORWARD_TIMEOUT_MAX_MS', async () => {
  const router = g.gw.router;
  assert.deepEqual(router.timeoutFor('execute_luau', 'win', { timeoutMs: HEALTH_FORWARD_TIMEOUT_MAX_MS * 10 }), { ms: HEALTH_FORWARD_TIMEOUT_MAX_MS, rule: 'health.HEALTH_FORWARD_TIMEOUT_MAX_MS' });
  assert.deepEqual(router.timeoutFor('execute_luau', 'win', { timeoutMs: 5000, timeoutRule: 'the test\'s limit' }), { ms: 5000, rule: 'the test\'s limit' });
  assert.equal(router.timeoutFor('execute_luau', 'win').rule, 'health.callTimeoutMs', 'without one, the tool\'s usual limit');

  // execute_luau's own timeout argument lengthens the usual limit, never shortens it, and is capped too.
  const usual = router.timeoutFor('execute_luau', 'win');
  assert.deepEqual(router.timeoutFor('execute_luau', 'win', { askedSeconds: 200 }), { ms: 200_000 + HEALTH_ASKED_TIMEOUT_MARGIN_MS, rule: 'health.HEALTH_ASKED_TIMEOUT_TOOLS' });
  assert.equal(router.timeoutFor('execute_luau', 'win', { askedSeconds: 900 }).ms, HEALTH_FORWARD_TIMEOUT_MAX_MS);
  for (const askedSeconds of [5, 0, -1, undefined, null, 'soon']) assert.deepEqual(router.timeoutFor('execute_luau', 'win', { askedSeconds }), usual);
  assert.equal(router.timeoutFor('screen_capture', 'win', { askedSeconds: 200 }).rule, 'health.callTimeoutMs', 'only the tools listed');
  assert.equal(router.timeoutFor('execute_luau', 'win', { timeoutMs: 5000, askedSeconds: 200 }).ms, 5000, "a gateway tool's own limit still wins");

  const started = Date.now();
  const r = await router.forward('echo', { target_studio_id: 'win:slow', delay_ms: 10_000 }, { timeoutMs: 300, timeoutRule: 'the test\'s limit' });
  assert.ok(Date.now() - started < 9000, 'gave up at the per-call limit');
  // Let the mock finish the abandoned call, so closing the gateway leaves no mock process behind.
  await sleep(10_000);
  assert.equal(r.isError, true);
  const d = (await decisions('health.HEALTH_NEVER_RETRY_TIMED_OUT_CALLS')).find((x) => x.studio === 'win:slow');
  assert.deepEqual([d.detail.timeoutMs, d.detail.timeoutRule], [300, 'the test\'s limit']);
});
