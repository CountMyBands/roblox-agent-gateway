// run_playtest through the real Router, studios and playtests features: a fake Studio MCP server answers the harness
// protocol over execute_luau (Server datamodel only in Play), wait_for_playtest and start_stop_play are the real ones, and
// the test copy is a fake opener over that server. Also stop() closing a run's copy, and the network option's delay
// (network.js), which is in Studio's own settings file on a machine: a run never leaves it there. Nothing touches a real
// machine or file outside a temp dir.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Router } from '../src/core/router.js';
import { createFeature as createStudios } from '../src/features/studios/index.js';
import { createFeature as createPlaytests } from '../src/features/playtests/index.js';
import { createFeature as createScripted } from '../src/features/scripted/index.js';
import { createNetwork } from '../src/features/scripted/network.js';
import { lagLiteral, replicationLagIn, swapLocalReplicationLag, withReplicationLag } from '../src/machines/hosts/common.js';
import { allThere } from './copy-code.mjs';
import { until } from './scripted-fakes.mjs';

const text = (value, isError = false) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], isError });
const textOf = (r) => (r?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const TOOLS = ['list_roblox_studios', 'get_studio_state', 'execute_luau', 'start_stop_play'];

function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-scripted-'));
  const server = path.join(root, 'src/Common/Server/Services/Core/PlayTest');
  const client = path.join(root, 'src/Common/Client/Controllers/Core/PlayTest');
  fs.mkdirSync(path.join(server, 'Units'), { recursive: true });
  fs.mkdirSync(path.join(server, 'Suites'), { recursive: true });
  fs.mkdirSync(client, { recursive: true });
  fs.writeFileSync(path.join(server, 'Service.lua'), 'return {}');
  fs.writeFileSync(path.join(client, 'Controller.lua'), 'return {}');
  fs.writeFileSync(path.join(client, 'Runner.lua'), 'return {}');
  fs.writeFileSync(path.join(server, 'Units', 'Math.lua'), 'return {}');
  fs.writeFileSync(path.join(server, 'Suites', 'Round.lua'), 'return {}');
  fs.writeFileSync(path.join(root, 'default.project.json'), '{}');
  return { id: 'p1', name: 'Game', projectPath: path.join(root, 'default.project.json') };
}

/** A Studio MCP server with one Studio that runs the harness protocol. */
function harnessBackend(id) {
  const s = { id: 'copy', name: 'Game copy', mode: 'Edit', request: null };
  const b = {
    id, label: `${id} label`, enabled: true, state: 'connected', remote: true, generation: 0, calls: [],
    tools: TOOLS.map((name) => ({ name, inputSchema: { type: 'object', properties: name === 'list_roblox_studios' ? {} : { studio_id: { type: 'string' } } } })),
    async call(tool, args) {
      b.calls.push({ tool, mode: s.mode, datamodel: args.datamodel_type, code: String(args.code ?? '') });
      if (tool === 'list_roblox_studios') return text({ studios: [{ id: s.id, name: s.name }] });
      if (args.studio_id !== s.id) return text('no such Studio', true);
      if (tool === 'get_studio_state') return text(`- Current Studio Mode: ${s.mode}\n- Available DataModels: ${s.mode === 'Play' ? 'Client, Server' : 'Edit'}`);
      if (tool === 'start_stop_play') { s.mode = args.is_start ? 'Play' : 'Edit'; return text(args.is_start ? 'Started play' : 'Stopped play'); }
      const code = String(args.code);
      if (args.datamodel_type === 'Server' && s.mode !== 'Play') return text('Target is not reachable (the Server datamodel is not available)', true);
      if (code.includes('Instance.new("ModuleScript")')) return text('OK 5 ServerScriptService.PlayTest ReplicatedStorage.PlayTest AT {"Server":["ServerScriptService","PlayTest"],"Client":["ReplicatedStorage","PlayTest"]} LOADQ 0');
      if (code.includes('SOURCES_CHECK')) return text(allThere(code));
      if (code.includes('RunUnits')) return text('STARTED');
      if (code.includes('UNITS_NOT_STARTED')) return text(JSON.stringify({ Ok: true, Seconds: 0.1, Cases: [{ Suite: 'Math', Case: 'adds', Status: 'pass', Seconds: 0.01 }] }));
      if (code.includes('"READY"')) return text('READY');
      if (code.includes('SetAttribute("Request"')) { s.request = /Id = "([^"]+)"/.exec(code)?.[1]; return text('SENT'); }
      if (code.includes('"PENDING"')) return text(JSON.stringify({ Id: s.request, Ok: true, Result: { Ok: true, Seconds: 2, Cases: [{ Suite: 'Round', Case: 'runs', Status: 'pass', Seconds: 2 }] } }));
      if (code.includes('LogService')) return text('[]');
      return text('unexpected code', true);
    },
    async answersPing() { return true; },
    async restartIfSilent() { return 'answers'; },
    async restart() { return true; },
    async connect() { return true; },
    summary() { return { name: id }; },
  };
  return b;
}

function setup() {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const mac = harnessBackend('mac');
  const router = new Router({ rules, activity, backends: [mac], mode: 'full' });
  const sleep = async () => {};
  const studios = createStudios({ rules, activity, router, deps: {} });
  const playtests = createPlaytests({ rules, activity, router, deps: { studios: studios.studios, sleep, forward: (n, a) => router.forward(n, a) } });
  const project = repo();
  const opened = [];
  const closed = [];
  const scripted = createScripted({
    rules, activity, router,
    deps: {
      playtests,
      testCopies: { copies: { async open(args, callCtx) { opened.push({ args, callCtx }); return { ok: true, purpose: args.purpose, opened: { ok: true, status: 'connected', target_studio_id: 'mac:copy' } }; } } },
      closeStudio: async (args) => { closed.push(args.target_studio_id); return { ok: true, closed: true }; },
      projects: { find: (q) => (q === 'Game' ? { project } : { error: 'no' }) },
      sleep,
    },
  });
  router.use({ tools: [...studios.tools, ...playtests.tools, ...scripted.tools], hooks: { guardCall: studios.studios.guardCall, decorateResult: playtests.playtests.decorateResult } });
  return { router, mac, playtests, scripted, opened, closed, activity, stop: () => { playtests.stop(); studios.stop(); } };
}

/** The run's wrap-up after its answer: Play stopped, the copy closed, then its turns ended. */
async function settled(s) {
  await s.scripted.idle();
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
}

test('run_playtest through the router: real queue and Play, units in Edit, suites on the Server in Play', async (t) => {
  const s = setup();
  t.after(s.stop);
  const r = await s.router.call('run_playtest', { project: 'Game', async: false, intent: 'Release check for Game' });
  const value = JSON.parse(textOf(r));
  assert.equal(r.isError, false, textOf(r));
  assert.equal(value.ok, true);
  assert.equal(value.units.passed, 1);
  assert.equal(value.suites.passed, 1);
  assert.deepEqual([value.code.source, value.code.checked.copies], ['folder', 1]);
  assert.equal(s.opened[0].args.purpose, 'Release check for Game', 'the copy is named with the intent');
  assert.equal(s.opened[0].callCtx.intent, 'Release check for Game', 'the router hands the intent on');
  await settled(s); // Play stops and the copy closes after the answer (10x plan E1)
  assert.deepEqual(s.closed, ['mac:copy']);

  const luau = s.mac.calls.filter((c) => c.tool === 'execute_luau');
  assert.ok(luau.filter((c) => c.code.includes('RunUnits')).every((c) => c.mode === 'Edit' && c.datamodel === 'Edit'));
  assert.ok(luau.filter((c) => c.datamodel === 'Server').every((c) => c.mode === 'Play'), 'Server calls only while in Play');
  assert.deepEqual(s.mac.calls.filter((c) => c.tool === 'start_stop_play').map((c) => c.mode), ['Edit', 'Play'], 'started once, stopped once');
  assert.equal(s.playtests.playtests.holderOf('mac:copy'), null, 'the turn ended with Play');
  // Observe mode never runs it: it opens copies and plays.
  const observe = new Router({ rules: s.router.rules, activity: s.activity, backends: [s.mac], mode: 'observe' });
  observe.use({ tools: s.scripted.tools });
  const refused = await observe.call('run_playtest', { project: 'Game', intent: 'x' });
  assert.equal(refused.isError, true);
  assert.match(textOf(refused), /GATEWAY_MODE/);
});

test('run_playtest: stop() closes the copies runs still have open', async (t) => {
  const s = setup();
  t.after(s.stop);
  let release;
  const gate = new Promise((r) => { release = r; });
  // Hold the run inside the copy, at the inject call.
  const call = s.mac.call.bind(s.mac);
  s.mac.call = async (tool, args) => { if (String(args.code ?? '').includes('Instance.new("ModuleScript")')) await gate; return call(tool, args); };
  const run = s.router.call('run_playtest', { project: 'Game', async: false, intent: 'x' });
  // Its code is frozen first; then it is held at the write of its tests.
  await until(() => s.opened.length);
  await new Promise((r) => setImmediate(r));
  await s.scripted.stop();
  assert.deepEqual(s.closed, ['mac:copy']);
  release();
  await run;
  assert.deepEqual(s.closed, ['mac:copy'], 'not closed twice');
});

test('PLAYTESTS_RUN_END_ENDS_TURN: a run that could not stop Play ends its turn when it ends, so an update drain stops waiting on it', async (t) => {
  const s = setup();
  t.after(s.stop);
  const call = s.mac.call.bind(s.mac);
  // Studio takes the start but never the stop: the copy stays in Play.
  s.mac.call = async (tool, args) => (tool === 'start_stop_play' && args.is_start === false ? text('Studio did not answer the stop', true) : call(tool, args));
  const r = await s.router.call('run_playtest', { project: 'Game', async: false, intent: 'Release check for Game' });
  const value = JSON.parse(textOf(r));
  await settled(s); // the run ends its turns once its copies are wrapped up, after the answer (10x plan E1)
  assert.equal(s.playtests.playtests.holderOf('mac:copy'), null, 'the turn ended with the run');
  const ended = s.activity.list().filter((e) => e.kind === 'decision' && e.constant === 'playtests.PLAYTESTS_RUN_END_ENDS_TURN');
  assert.equal(ended.length, 1);
  assert.match(ended[0].summary, new RegExp(`on mac:copy ended: its run_playtest run ${value.run} ended while still holding it \\(Play was not stopped there\\)`));
});

const SETTINGS = '<roblox>\n<Item class="NetworkSettings">\n<Properties>\n<double name="IncomingReplicationLag">0</double>\n<bool name="PrintJoinSizeBreakdown">false</bool>\n</Properties>\n</Item>\n</roblox>\n';

/** The network option on one machine: its settings file (machine.value), and copies' Studios that write it when set, as Studio does. */
function lagged() {
  const machine = { value: 0 };
  const copies = new Map();
  const host = {
    async replicationLag(value = null) {
      const before = machine.value;
      if (value !== null) machine.value = value;
      return { found: true, value: before };
    },
  };
  const activity = new Activity(createRegistry());
  const network = createNetwork({
    activity, hostFor: () => ({ host }), quietWindow: async (_machine, task) => task(),
    luau: async (target, code) => {
      const v = Number(/= ([0-9.]+)/.exec(code)?.[1]);
      copies.set(target, v);
      machine.value = v;
      return { text: String(v), isError: false };
    },
  });
  return { machine, host, copies, activity, network };
}

test("applySolo: Studio writing the delay to the file again just after it is put back (2026-12-10) doesn't fail the run or leave the machine lagged", async () => {
  const s = lagged();
  // The copy's Studio writes its settings a moment late: the first put-back after it took the delay is overwritten.
  const write = s.host.replicationLag.bind(s.host);
  let late = true;
  s.host.replicationLag = async (value = null) => {
    const r = await write(value);
    if (value !== null && late && s.copies.get('mac:c1') > 0) { late = false; s.machine.value = s.copies.get('mac:c1'); }
    return r;
  };
  const r = await s.network.applySolo({ target: 'mac:c1', machine: 'mac', lag: 0.2, label: 'run_playtest Game' });
  assert.deepEqual(r, { machineValue: 0 });
  assert.equal(s.copies.get('mac:c1'), 0.2, 'the copy plays with the delay');
  assert.equal(s.machine.value, 0.2, 'Studio wrote it again');
  assert.deepEqual(s.network.pending(), { mac: 0 }, 'the put-back is still owed');
  assert.ok(s.activity.list().some((e) => /still holds IncomingReplicationLag 0\.2, not 0 \(Studio wrote it again after it was put back\)/.test(e.message ?? '')));
  // A Studio starting there meanwhile finds the file put back.
  await s.network.beforeStart('mac');
  assert.equal(s.machine.value, 0);
  assert.deepEqual(s.network.pending(), {});
  // A second run on the machine takes 0 as its value, not a delay the first copy's Studio wrote.
  s.machine.value = 0.2;
  const second = await s.network.applySolo({ target: 'mac:c2', machine: 'mac', lag: 0.15, label: 'run_playtest Other' });
  assert.deepEqual(second, { machineValue: 0 });
  assert.equal(s.machine.value, 0);
  // After the runs the copies go back and the file is checked.
  await s.network.restore({ target: 'mac:c1', copy: 'mac:c1', machine: 'mac', value: 0, label: 'run_playtest Game', solo: true });
  await s.network.restore({ target: 'mac:c2', copy: 'mac:c2', machine: 'mac', value: 0, label: 'run_playtest Other', solo: true });
  assert.equal(s.machine.value, 0);
  assert.deepEqual([s.copies.get('mac:c1'), s.copies.get('mac:c2')], [0, 0]);
  assert.deepEqual(s.network.active(), {});
});

test('settings file helpers: read the delay, change only its value, write in one move', async () => {
  assert.equal(replicationLagIn(SETTINGS), 0);
  assert.equal(replicationLagIn(SETTINGS.replace('>0<', '>0.12299999999999999822<')), 0.123);
  assert.equal(replicationLagIn('<roblox/>'), null);
  const changed = /** @type {string} */ (withReplicationLag(SETTINGS, 0.25));
  assert.equal(changed, SETTINGS.replace('<double name="IncomingReplicationLag">0</double>', '<double name="IncomingReplicationLag">0.25</double>'));
  assert.equal(withReplicationLag('<roblox/>', 1), null);
  for (const bad of [-1, Number.NaN, '', null, true, 'x']) assert.throws(() => lagLiteral(bad), /not a number of seconds/);
  assert.equal(lagLiteral(0.1), '0.1');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-network-'));
  const file = path.join(dir, 'GlobalSettings_13.xml');
  fs.writeFileSync(file, SETTINGS);
  const files = fs.promises;
  assert.deepEqual(await swapLocalReplicationLag({ files, file, value: null }), { found: true, value: 0 });
  assert.equal(fs.readFileSync(file, 'utf8'), SETTINGS, 'a read leaves it as it was');
  assert.deepEqual(await swapLocalReplicationLag({ files, file, value: 0.5 }), { found: true, value: 0 });
  assert.equal(fs.readFileSync(file, 'utf8'), changed.replace('0.25', '0.5'));
  assert.equal(fs.existsSync(`${file}.part`), false);
  assert.deepEqual(await swapLocalReplicationLag({ files, file: path.join(dir, 'none.xml'), value: 1 }), { found: false, value: null });
});
