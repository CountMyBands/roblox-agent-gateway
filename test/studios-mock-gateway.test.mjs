// The studios and playtests features on a real gateway with the mock Studio
// MCP server (test/mock-studio-backend.mjs) over stdio: real Backends, real
// SDK timeouts, studio_id filled in, a stuck Studio quarantined and answered
// for, and a full queue → start → READY → stop round.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mockMachine, startGateway, textOf } from './helpers.mjs';
import { createFeature as createStudios } from '../src/features/studios/index.js';
import { createFeature as createPlaytests } from '../src/features/playtests/index.js';

test('real backends: a stuck Studio is quarantined and answered for, and a playtest round runs end to end', async (t) => {
  const g = await startGateway([
    mockMachine('mac', { MOCK_STUDIOS: '[{"id":"alpha","name":"Alpha"},{"id":"stuck","name":"Stuck","stuck":true}]' }),
  ], {
    mode: 'full',
    values: [
      { rule: 'health.probeTimeoutMs', scope: 'machine', target: 'mac', value: 500 },
    ],
  });
  const { rules, activity, router } = g.gw;
  // mac:alpha stands for a window the gateway opened: agents start Play only there (PLAYTESTS_ONLY_GATEWAY_WINDOWS).
  const studios = createStudios({ rules, activity, router, machines: g.gw.backends, deps: { hooks: { openedAs: (id) => (id === 'mac:alpha' ? { launched: true } : null) } } });
  const playtests = createPlaytests({ rules, activity, router, deps: { studios: studios.studios, sleep: async () => {} } });
  t.after(async () => { playtests.stop(); studios.stop(); await g.close(); });
  const tool = (name) => [...studios.tools, ...playtests.tools].find((x) => x.name === name);

  const listed = JSON.parse(textOf(await tool('list_roblox_studios').handler({})));
  assert.deepEqual(listed.studios.map((s) => s.target_studio_id), ['mac:alpha', 'mac:stuck']);
  // The mock's execute_luau does not return a place report, so the place is a problem, not data.
  assert.match(listed.studios[0].placeProblem, /not published/);
  // The stuck Studio's place read timed out (one strike, being re-checked).
  assert.equal(studios.studios.isUnresponsive('mac:stuck'), true);

  // Another timeout through the guard quarantines it; then reads fail fast with a known state.
  assert.equal(await studios.studios.studioState('mac:stuck'), null);
  assert.equal(studios.studios.isQuarantined('mac:stuck'), true);
  const started = Date.now();
  const read = await studios.studios.callStudio('mac:stuck', 'get_studio_state', {}, 30_000);
  assert.ok(Date.now() - started < 24_000, 'failed fast, nothing sent');
  assert.match(read.error, /^- Current Studio Mode: Unknown \(not responding\)/);

  const turn = JSON.parse(textOf(await tool('wait_for_playtest').handler({ target_studio_id: 'mac:alpha', wait_seconds: 0, label: 'round' })));
  assert.equal(turn.status, 'granted');
  const start = await tool('start_stop_play').handler({ target_studio_id: 'mac:alpha', is_start: true }, {});
  assert.equal(start.isError, false, textOf(start));
  assert.match(textOf(start), /Started play\nPlay mode is READY - get_studio_state reports: - Current Studio Mode: Play/);
  assert.equal(playtests.playtests.holderOf('mac:alpha').state, 'playing');
  const stop = await tool('start_stop_play').handler({ target_studio_id: 'mac:alpha', is_start: false }, {});
  assert.match(textOf(stop), /Edit mode is READY/);
  assert.equal(playtests.playtests.holderOf('mac:alpha'), null);
});
