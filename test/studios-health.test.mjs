// The per-Studio circuit breaker on its own: strikes, quarantine after
// HEALTH_QUARANTINE_AFTER, re-checks with a doubling backoff, rejoining, and
// the identity helpers that name Studios nobody can ask. A fake clock drives
// every timer, so nothing waits.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { createHealth } from '../src/features/studios/health.js';
import { describeUnknownStudio, formatDuration, identifyStudios, nameUnpublishedStudios, placeFromListedName } from '../src/features/studios/identity.js';
import { HEALTH_QUARANTINE_AFTER, HEALTH_QUARANTINE_RECHECK_MAX_MS, HEALTH_QUARANTINE_RECHECK_MS } from '../src/constants/health.js';

/** Timers that run only when the test advances time. */
function fakeClock(start = 1_700_000_000_000) {
  let t = start;
  /** @type {{at: number, fn: () => void}[]} */
  let timers = [];
  return {
    now: () => t,
    setTimer(fn, ms) { const h = { at: t + ms, fn }; timers.push(h); return h; },
    clearTimer(h) { timers = timers.filter((x) => x !== h); },
    pending: () => timers.map((x) => x.at - t).sort((a, b) => a - b),
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((x) => x !== due);
        t = due.at;
        due.fn();
        for (let i = 0; i < 10; i++) await Promise.resolve();
      }
      t = end;
    },
  };
}

function setup(outcomes = []) {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const clock = fakeClock();
  const checks = [];
  const quarantined = [];
  const rejoined = [];
  const health = createHealth({
    rules, activity, clock,
    recheck: async (fullId, timeoutMs) => { checks.push({ fullId, timeoutMs }); return outcomes.length ? outcomes.shift() : 'timeout'; },
    onQuarantine: (id) => quarantined.push(id),
    onRejoin: (id, o) => rejoined.push([id, o.wasQuarantined]),
  });
  return { rules, activity, clock, checks, quarantined, rejoined, health };
}

test('one timeout marks a Studio unresponsive and re-checks it at once; an answer clears it', async () => {
  const s = setup(['ok']);
  s.health.timedOut('pc:a', { error: 'Request timed out', tool: 'execute_luau' });
  assert.equal(s.health.unresponsive('pc:a'), true);
  assert.equal(s.health.blocked('pc:a'), null, 'one strike does not quarantine');
  assert.deepEqual(s.clock.pending(), [0], 'the re-check is immediate');
  await s.clock.advance(0);
  assert.equal(s.checks[0].timeoutMs, 8000, 'the re-check uses health.probeTimeoutMs');
  assert.deepEqual(s.health.state('pc:a'), { state: 'ok' });
  assert.deepEqual(s.rejoined, [['pc:a', false]]);
  const events = s.activity.list().filter((e) => e.type === 'health').map((e) => e.message);
  assert.match(events[0], /not responding: 'execute_luau' Request timed out/);
  assert.match(events[1], /answering again after 0s/);
});

test(`${HEALTH_QUARANTINE_AFTER} timeouts quarantine a Studio: a Decision names the constant, re-checks back off to the cap, and it rejoins`, async () => {
  const s = setup(['timeout', 'timeout', 'timeout', 'timeout', 'ok']);
  s.health.timedOut('pc:a', { tool: 'echo' });
  s.health.timedOut('pc:a', { tool: 'echo' });
  const b = s.health.blocked('pc:a');
  assert.equal(b?.quarantined, true);
  assert.equal(b?.strikes, 2);
  assert.equal(b?.quarantinedUntil, new Date(s.clock.now() + HEALTH_QUARANTINE_RECHECK_MS).toISOString());
  assert.deepEqual(s.quarantined, ['pc:a']);
  const d = s.activity.list().find((e) => e.kind === 'decision' && e.constant === 'health.HEALTH_QUARANTINE_AFTER');
  assert.equal(d.action, 'hold');
  assert.equal(d.studio, 'pc:a');
  // The queued immediate re-check from the first strike was replaced by the quarantine schedule.
  assert.deepEqual(s.clock.pending(), [HEALTH_QUARANTINE_RECHECK_MS]);
  const gaps = [];
  for (let i = 0; i < 4; i++) { const next = s.clock.pending()[0]; gaps.push(next); await s.clock.advance(next); }
  assert.deepEqual(gaps, [15_000, 30_000, 60_000, 120_000]);
  assert.deepEqual(s.clock.pending(), [HEALTH_QUARANTINE_RECHECK_MAX_MS], 'capped at HEALTH_QUARANTINE_RECHECK_MAX_MS');
  await s.clock.advance(HEALTH_QUARANTINE_RECHECK_MAX_MS);
  assert.equal(s.health.blocked('pc:a'), null);
  assert.deepEqual(s.rejoined, [['pc:a', true]]);
});

test('the gateway\'s own reads alone never quarantine a Studio: it is re-checked on the same schedule, and one timed-out call of somebody\'s does', async () => {
  const s = setup();
  s.health.timedOut('pc:loading', { tool: 'execute_luau', own: true });
  await s.clock.advance(0); // the immediate re-check goes unanswered too
  const gaps = [];
  for (let i = 0; i < 5; i++) { const next = s.clock.pending()[0]; gaps.push(next); await s.clock.advance(next); }
  assert.deepEqual(gaps, [15_000, 30_000, 60_000, 120_000, HEALTH_QUARANTINE_RECHECK_MAX_MS]);
  assert.equal(s.health.blocked('pc:loading'), null, 'a call to it is still sent');
  assert.equal(s.health.unresponsive('pc:loading'), true, 'it shows as not answering');
  assert.deepEqual(s.health.stuck().map((e) => e.targetStudioId), ['pc:loading'], 'and a copy that never answers is still found and closed');
  assert.deepEqual(s.quarantined, []);

  s.health.timedOut('pc:loading', { tool: 'execute_luau' });
  assert.equal(s.health.blocked('pc:loading')?.quarantined, true);
  assert.deepEqual(s.clock.pending(), [HEALTH_QUARANTINE_RECHECK_MS]);
});

test('a re-check confirms a timed-out call: both together quarantine', async () => {
  const s = setup(['timeout']);
  s.health.timedOut('pc:a', { tool: 'echo' });
  assert.deepEqual(s.health.stuck(), [], 'one timeout may be a hiccup');
  await s.clock.advance(0);
  assert.equal(s.health.blocked('pc:a')?.quarantined, true);
});

test('a severe timeout (a full call timeout) quarantines on its own; a skipped re-check learns nothing; forget drops it', async () => {
  const s = setup(['skipped']);
  s.health.timedOut('pc:b', { tool: 'echo', severe: true });
  assert.equal(s.health.blocked('pc:b')?.strikes, HEALTH_QUARANTINE_AFTER);
  await s.clock.advance(HEALTH_QUARANTINE_RECHECK_MS);
  assert.equal(s.health.blocked('pc:b')?.strikes, HEALTH_QUARANTINE_AFTER, 'a skipped re-check adds no strike');
  assert.deepEqual(s.clock.pending(), [HEALTH_QUARANTINE_RECHECK_MS], 'and does not back off');
  s.health.forget('pc:b');
  assert.deepEqual(s.health.state('pc:b'), { state: 'ok' });
  assert.deepEqual(s.clock.pending(), []);
  assert.deepEqual(s.health.summary(), []);
});

test('the re-check honours a per-machine quick check timeout, and last errors are cut', async () => {
  const s = setup(['ok']);
  s.rules.useValues({ machines: { mac: { 'health.probeTimeoutMs': 1500 } } });
  s.health.timedOut('mac:x', { error: 'e'.repeat(1000) });
  assert.equal(s.health.state('mac:x').lastError.length, 300);
  await s.clock.advance(0);
  assert.equal(s.checks[0].timeoutMs, 1500);
});

test('identity: a Studio nobody can ask is matched to its process by elimination', () => {
  const studios = [
    { target_studio_id: 'pc:known', placeId: 111, names: ['Hollow Game'] },
    { target_studio_id: 'pc:mystery', names: [] },
  ];
  const processes = [
    { pid: 1, title: 'Hollow Game - Roblox Studio', placeId: 111, age: 30 },
    { pid: 2, title: 'Obby.rbxl - Roblox Studio', file: 'C:\\Games\\Obby.rbxl', age: 4000 },
  ];
  const ids = identifyStudios(studios, processes);
  assert.deepEqual(ids.get('pc:mystery'), { pid: 2, title: 'Obby.rbxl - Roblox Studio', file: 'C:\\Games\\Obby.rbxl', processUptimeSeconds: 4000 });
  assert.equal(ids.has('pc:known'), false);
  assert.equal(describeUnknownStudio({ unresponsive: true, identity: ids.get('pc:mystery'), listedForSeconds: 75 }), 'Unresponsive Studio (pid 2 "Obby.rbxl - Roblox Studio" Obby.rbxl up 1h6m, listed for 1m)');
  assert.equal(describeUnknownStudio({ unresponsive: false, identity: null, listedForSeconds: null }), 'Unidentified Studio');
  // Two unknowns and two processes left: candidates, not a guess.
  const two = identifyStudios([{ target_studio_id: 'pc:a' }, { target_studio_id: 'pc:b' }], processes);
  assert.equal(two.get('pc:a').candidates.length, 2);
  // An unpublished place is named after its file.
  const names = nameUnpublishedStudios([{ target_studio_id: 'pc:known', placeId: 111, names: ['Hollow Game'] }, { target_studio_id: 'pc:u', unpublished: true }], processes);
  assert.equal(names.get('pc:u'), 'Obby.rbxl');
  assert.deepEqual(placeFromListedName('Hollow Game (placeId: 42)'), { placeId: 42, file: null });
  assert.deepEqual(placeFromListedName('C:\\x\\Obby.rbxlx'), { placeId: null, file: 'Obby.rbxlx' });
  assert.deepEqual([formatDuration(5), formatDuration(600), formatDuration(7200), formatDuration(90000)], ['5s', '10m', '2h', '1d1h']);
});
