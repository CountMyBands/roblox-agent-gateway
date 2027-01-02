// gateway_status and gateway_restart (src/features/status) behind the real
// Router with fake machines and fake feature sources: v2's report shape
// (machines without how they are reached, active calls, unresponsive
// Studios, transfer, assets, playtests, launches) plus sign-in, test copies
// and run_playtest; restarts, refusals as Decisions, observe mode.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Router } from '../src/core/router.js';
import { createFeature } from '../src/features/status/index.js';

const textOf = (r) => (r?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const NOW = Date.parse('2026-12-04T12:00:00Z');

function fakeBackend(id, { remote = false, state = 'connected', enabled = true, restartOk = true } = {}) {
  const b = {
    id, label: `${id} label`, enabled, state, remote, generation: 0, tools: [{ name: 'execute_luau' }], restarts: [],
    async restart(reason) { b.restarts.push(reason); if (restartOk === 'throw') throw new Error('ssh refused'); return restartOk; },
    summary() {
      return {
        name: id, label: b.label, state: b.state, remote, tools: 1, toolsFrom: 'live', connectedAt: state === 'connected' ? new Date(NOW - 60_000).toISOString() : null,
        lastError: state === 'connected' ? null : 'spawn failed', inFlight: 2, lastRestart: null,
        // What a careless summary might leak; gateway_status strips it.
        command: 'ssh', args: ['mac'], env: { SECRET: 'x' }, pid: 42,
      };
    },
  };
  return b;
}

function setup({ deps = {}, mode = 'full', values } = {}) {
  const rules = createRegistry();
  if (values) rules.useValues(values);
  const activity = new Activity(rules);
  const win = fakeBackend('win');
  const mac = fakeBackend('mac', { remote: true, state: 'down' });
  const off = fakeBackend('old', { remote: true, enabled: false, state: 'disabled' });
  const router = new Router({ rules, activity, backends: [win, mac, off], mode });
  const feature = createFeature({ rules, activity, router, now: () => NOW, deps });
  router.use({ tools: feature.tools });
  const status = async () => JSON.parse(textOf(await router.call('gateway_status', {})));
  return { rules, activity, router, feature, win, mac, off, status };
}

const sources = () => ({
  signIn: { summary: () => ({ win: { state: 'signed_in', since: null, checkedAt: '2026-12-04T11:59:00.000Z' }, mac: { state: 'signed_out', message: 'signed out', fix: 'sign in', since: null, checkedAt: '2026-12-04T11:59:00.000Z' } }) },
  launcher: { summary: () => ({ active: [], recent: [{ key: 'win:place:1', launched: true, outcome: 'connected' }] }) },
  playtests: { summary: () => ({ 'mac:a': { agentPlay: true, holder: null, waiting: [] } }) },
  studios: {
    healthSummary: () => [{ targetStudioId: 'win:s2', state: 'unresponsive', since: '2026-12-04T11:58:00.000Z', lastError: 'timed out', lastTool: 'execute_luau', strikes: 2, quarantined: true }],
    snapshot: () => [
      { target_studio_id: 'win:s1', name: 'Game', busy: 1, lastCallAt: new Date(NOW - 5000).toISOString(), listedSince: '2026-12-04T10:00:00.000Z', place: { placeId: 1 } },
      { target_studio_id: 'win:s2', name: 'Stuck', busy: 0, lastCallAt: null, listedSince: '2026-12-04T11:00:00.000Z', place: { placeId: 2, name: 'Stuck place' } },
    ],
  },
  testCopies: { list: () => [{ target: 'mac:c1', machine: 'mac', purpose: 'Edge cleanup verify', state: 'open' }] },
  uploads: { list: () => ({ pending: [{ id: 1 }, { id: 2 }], needsYou: 1, locked: false, history: [] }) },
  uploadAccount: () => 'Main account',
  transfer: {
    statusForAgents: () => ({ tailscale: 'off', ttlHours: 24, pending: 0, machines: [{ name: 'win' }] }),
    summary: () => ({ machines: [{ name: 'win', relay: { ok: true } }, { name: 'mac', relay: { ok: false } }] }),
  },
  scripted: { summary: () => ({ running: 1, maxCopies: 3, runs: 1 }) },
});

test('gateway_status: machines as v2 showed them, never how they are reached', async () => {
  const s = setup({ deps: sources(), values: { global: {}, machines: { mac: { 'machines.mode': 'both', 'testCopies.maxPerMachine': 2, 'tools.disabled': ['start_stop_play'] } } } });
  const st = await s.status();
  assert.deepEqual(st.machines.map((m) => m.name), ['win', 'mac', 'old']);
  const [win, mac, old] = st.machines;
  for (const m of st.machines) for (const k of ['command', 'args', 'env', 'pid']) assert.equal(k in m, false, `${m.name} hides ${k}`);
  assert.equal(win.hub, true);
  assert.equal('hub' in mac, false);
  assert.equal(win.state, 'connected');
  assert.equal(win.uptimeMs, 60_000);
  assert.equal(win.toolCount, 1);
  assert.equal(win.inFlight, 2);
  assert.equal(win.unresponsiveStudios, 1);
  assert.equal(win.signIn, 'signed_in');
  assert.deepEqual(win.relay, { ok: true });
  assert.equal(win.agentPlay, true);
  assert.equal(win.autoPick, false, 'playtests are on for mac only ("Playtests here" merged autoPick)');
  assert.equal(win.maxTestCopies, 3, 'Test copies at once: 3 unless set (one cap for every copy since 2026-12-07)');
  assert.equal(mac.state, 'down');
  assert.equal(mac.lastError, 'spawn failed');
  assert.equal(mac.uptimeMs, null);
  assert.equal(mac.signIn, 'signed_out');
  assert.equal(mac.agentPlay, false);
  assert.equal(mac.playtestsAllowed, true);
  assert.equal(mac.autoPick, true);
  assert.equal(mac.maxTestCopies, 2);
  assert.equal(old.enabled, false);
  assert.equal(old.signIn, 'unknown');
});

test('gateway_status: active calls, unresponsive Studios, transfer, uploads, playtests, launches, sign-in, copies and run_playtest', async () => {
  const s = setup({ deps: sources() });
  const st = await s.status();
  assert.deepEqual(st.activeCalls, [{ target_studio_id: 'win:s1', calls: 1, startedAt: new Date(NOW - 5000).toISOString(), durationMs: 5000 }]);
  assert.equal(st.unresponsiveStudios.length, 1);
  assert.deepEqual(st.unresponsiveStudios[0], {
    targetStudioId: 'win:s2', state: 'unresponsive', since: '2026-12-04T11:58:00.000Z', lastError: 'timed out', lastTool: 'execute_luau', strikes: 2, quarantined: true,
    agentPlay: true, name: 'Stuck', listedSince: '2026-12-04T11:00:00.000Z', lastPlace: { placeId: 2, name: 'Stuck place' },
  });
  assert.deepEqual(st.transfer, { tailscale: 'off', ttlHours: 24, pending: 0, machines: [{ name: 'win' }] });
  assert.deepEqual(st.assets, { pending: 2, needsYou: 1, uploadsLocked: false, account: 'Main account' });
  assert.deepEqual(st.playtests, { 'mac:a': { agentPlay: true, holder: null, waiting: [] } });
  assert.equal(st.launches.recent[0].outcome, 'connected');
  assert.equal(st.signIn.mac.state, 'signed_out');
  assert.equal(st.signIn.mac.fix, 'sign in');
  assert.deepEqual(st.testCopies, [{ target: 'mac:c1', machine: 'mac', purpose: 'Edge cleanup verify', state: 'open' }]);
  assert.deepEqual(st.runPlaytest, { running: 1, maxCopies: 3, runs: 1 });
});

test('gateway_status: works with no sources wired, and a failing source only drops its part', async () => {
  const bare = await setup().status();
  assert.equal(bare.machines.length, 3);
  assert.deepEqual(bare.activeCalls, []);
  assert.deepEqual(bare.unresponsiveStudios, []);
  assert.equal(bare.assets, null);
  for (const k of ['transfer', 'playtests', 'launches', 'signIn', 'testCopies', 'runPlaytest']) assert.equal(k in bare, false, k);

  const deps = { ...sources(), launcher: { summary: () => { throw new Error('boom'); } }, activeCalls: () => [{ tool: 'execute_luau', target: 'win:s1', durationMs: 10 }] };
  const s = setup({ deps });
  const st = await s.status();
  assert.equal('launches' in st, false);
  assert.deepEqual(st.activeCalls, [{ tool: 'execute_luau', target: 'win:s1', durationMs: 10 }], 'the router\'s own list wins');

  // Sources wired after creation are read at call time.
  const late = setup();
  late.feature.status.setHooks({ scripted: { summary: () => ({ running: 0, maxCopies: 3, runs: 0 }) } });
  assert.deepEqual((await late.status()).runPlaytest, { running: 0, maxCopies: 3, runs: 0 });
});

test('gateway_status is read-only and runs in observe mode; gateway_restart is refused there', async () => {
  const s = setup({ mode: 'observe' });
  const [statusTool, restartTool] = s.feature.tools;
  assert.equal(statusTool.readOnly, true);
  assert.equal(restartTool.readOnly, false);
  const st = await s.router.call('gateway_status', {});
  assert.equal(st.isError, false);
  const r = await s.router.call('gateway_restart', { backend: 'mac', intent: 'mac is down' });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /GATEWAY_MODE/);
  assert.deepEqual(s.mac.restarts, []);
  // Listed with v2's descriptions; the example names the real hub.
  const listed = s.router.tools();
  const restart = listed.find((t) => t.name === 'gateway_restart');
  assert.match(restart.description, /not for one unresponsive Studio/);
  assert.equal(restart.inputSchema.properties.backend.description, "Machine name, e.g. 'win'.");
  assert.deepEqual(restart.inputSchema.required, ['backend', 'intent']);
  const status = listed.find((t) => t.name === 'gateway_status');
  assert.equal(status.inputSchema.required.includes('intent'), false, 'a read needs no intent');
});

test('gateway_restart: restarts the machine and answers as v2', async () => {
  const s = setup();
  const ok = await s.router.call('gateway_restart', { backend: 'mac', intent: 'mac is down' });
  assert.equal(ok.isError, false);
  assert.equal(textOf(ok), 'Backend restarted and connected.');
  assert.deepEqual(s.mac.restarts, ['gateway_restart tool']);

  const slow = fakeBackend('slow', { restartOk: false });
  const failing = fakeBackend('bad', { restartOk: 'throw' });
  const rules = createRegistry();
  const activity = new Activity(rules);
  const router = new Router({ rules, activity, backends: [slow, failing], mode: 'full' });
  router.use({ tools: createFeature({ rules, activity, router }).tools });
  const still = await router.call('gateway_restart', { backend: 'slow', intent: 'x' });
  assert.equal(still.isError, true);
  assert.equal(textOf(still), 'Restart started; backend is still unavailable.');
  const thrown = await router.call('gateway_restart', { backend: 'bad', intent: 'x' });
  assert.equal(thrown.isError, true);
  assert.equal(textOf(thrown), 'ssh refused');
});

test('gateway_restart: an unknown or turned-off machine is refused as a Decision naming machines.enabled', async () => {
  const s = setup();
  const unknown = await s.router.call('gateway_restart', { backend: 'nope', intent: 'x' });
  assert.equal(unknown.isError, true);
  assert.match(textOf(unknown), /^Unknown machine: 'nope'\. gateway_status lists the machine names\. \(rule: Machine enabled\)$/);
  const off = await s.router.call('gateway_restart', { backend: 'old', intent: 'x' });
  assert.equal(off.isError, true);
  assert.match(textOf(off), /Machine 'old' is not enabled in the gateway/);
  assert.deepEqual(s.off.restarts, []);
  const refusals = s.activity.list().filter((e) => e.kind === 'decision' && e.action === 'refuse' && e.rule === 'machines.enabled');
  assert.equal(refusals.length, 2);
  assert.equal(refusals[1].machine, 'old');
});

test('gateway_status and gateway_restart obey tools.disabled', async () => {
  const s = setup({ values: { global: { 'tools.disabled': ['gateway_restart'] }, machines: {} } });
  const r = await s.router.call('gateway_restart', { backend: 'mac', intent: 'x' });
  assert.equal(r.isError, true);
  assert.deepEqual(s.mac.restarts, []);
  assert.equal(s.router.tools().some((t) => t.name === 'gateway_restart'), false);
});
