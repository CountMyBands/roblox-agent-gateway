// The Activity view's model (dashboard/views/activity.js) and the API fields
// it reads: the feed's filters (Changes hides read-only calls by their
// `readOnly` flag), decision chips, a test copy's Edit/Play/Idle lane, and
// test-run summaries; /api/activity and /api/history mark read-only calls and
// /api/playtests carries idleCloseMinutes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mockMachine, startGateway } from './helpers.mjs';
import { constant } from '../src/constants/index.js';

globalThis.location ??= /** @type {*} */ ({ hash: '', pathname: '/', search: '' });
const A = await import('../dashboard/views/activity.js');

const MIN = 60 * 1000;
const at = (msAgo, now) => new Date(now - msAgo).toISOString();

test('feed: Changes hides reads, Failed shows errors, Gateway decisions only decisions; newest first', () => {
  const now = Date.now();
  const entries = [
    { kind: 'event', type: 'call', tool: 'script_read', readOnly: true, machine: 'win', studio: 'win:harbor', intent: 'Read the shop', at: at(5 * MIN, now) },
    { kind: 'event', type: 'call', tool: 'execute_luau', readOnly: false, machine: 'win', studio: 'win:harbor', intent: 'Move the lights', at: at(4 * MIN, now) },
    { kind: 'decision', rule: 'studio.launch.gapMs', ruleTitle: 'Gap between Studio launches', value: 15000, valueFrom: 'machine', action: 'hold', summary: 'Held launch 12 s', machine: 'agent', at: at(3 * MIN, now) },
    { kind: 'event', type: 'call', tool: 'run_playtest', readOnly: false, isError: true, intent: 'Release check', at: at(2 * MIN, now) },
    { kind: 'event', type: 'machine', message: 'agent connected', machine: 'agent', at: at(1 * MIN, now) },
  ];
  const labels = A.labelsFrom({ machines: [{ id: 'win', label: 'Windows PC' }, { id: 'agent', label: "Alex's MacBook" }], studios: [{ id: 'win:harbor', place: { name: 'Hollow Game' } }] });
  const changes = A.feedRows(entries, { filter: 'changes' }, labels);
  assert.deepEqual(changes.map((r) => r.text), ['Release check', 'Held launch 12 s', 'Move the lights'], 'reads and plain events are hidden, newest first');
  assert.deepEqual(changes[2].where, ['Windows PC', 'Hollow Game']);
  assert.equal(changes[1].who, 'Gateway');
  assert.deepEqual(changes[1].chip, { text: 'Gap between Studio launches', value: '15 s', fixed: false });
  assert.equal(A.feedRows(entries, { filter: 'all' }, labels).length, 5);
  assert.deepEqual(A.feedRows(entries, { filter: 'failed' }, labels).map((r) => r.text), ['Release check']);
  assert.deepEqual(A.feedRows(entries, { filter: 'decisions' }, labels).map((r) => r.kind), ['decision']);
  assert.deepEqual(A.feedRows(entries, { filter: 'all', machine: 'agent' }, labels).map((r) => r.text), ['agent connected', 'Held launch 12 s']);
  assert.deepEqual(A.feedRows(entries, { filter: 'all', search: 'lights' }, labels).map((r) => r.text), ['Move the lights']);
  assert.deepEqual(A.feedCounts(entries), { failed: 1, decisions: 1, reads: 1 });
});

test('a decision fixed in code gets a dashed chip with the constant\'s name', () => {
  assert.deepEqual(A.reasonChip({ constant: 'testCopies.TEST_COPIES_UNRESPONSIVE_CLOSE_MINUTES' }), { text: 'test copies unresponsive close minutes', value: '', fixed: true });
  assert.deepEqual(A.reasonChip({ rule: 'testCopies.idleCloseMinutes', ruleTitle: 'Close unused test copies after', value: 10 }), { text: 'Close unused test copies after', value: '10 min', fixed: false });
  assert.equal(A.formatValue(24, 'uploads.approvalExpiryHours'), '24 h');
  assert.equal(A.formatValue(true), 'On');
  assert.equal(A.formatValue(30, 'playtests.warmupSeconds'), '30 s');
  assert.equal(A.formatValue(1500, 'health.callTimeoutMs'), '1.5 s');
});

test('a test copy\'s lane: Edit, Play between start_stop_play calls, then Idle with its close time', () => {
  const now = Date.now();
  const copy = { target: 'agent:alley', machine: 'agent', openedAt: at(20 * MIN, now), lastUsedAt: at(5 * MIN, now), state: 'open' };
  const timeline = [
    { kind: 'event', type: 'call', tool: 'start_stop_play', studio: 'agent:alley', at: at(15 * MIN, now) },
    { kind: 'event', type: 'call', tool: 'start_stop_play', studio: 'agent:alley', at: at(8 * MIN, now) },
    { kind: 'event', type: 'call', tool: 'execute_luau', studio: 'agent:alley', at: at(5 * MIN, now) },
    { kind: 'event', type: 'call', tool: 'start_stop_play', studio: 'agent:other', at: at(6 * MIN, now) },
  ];
  const lane = A.laneOf(copy, timeline, {}, now, 10);
  assert.deepEqual(lane.segs.map((s) => s.kind), ['edit', 'play', 'edit', 'idle']);
  assert.equal(lane.segs[1].to - lane.segs[1].from, 7 * MIN);
  assert.equal(lane.mode, 'idle');
  assert.equal(lane.closesAt, now - 5 * MIN + 10 * MIN);

  const playing = A.laneOf({ ...copy, lastUsedAt: at(0, now) }, [], { 'agent:alley': { holder: { state: 'playing', since: at(3 * MIN, now) } } }, now, 10);
  assert.deepEqual(playing.segs.map((s) => s.kind), ['edit', 'play'], 'the queue\'s holder in Play shows as Play now');
  assert.equal(playing.closesAt, null);

  const old = A.laneOf({ ...copy, openedAt: at(90 * MIN, now), lastUsedAt: at(0, now) }, [], {}, now);
  assert.equal(old.segs[0].from, now - 30 * MIN, 'clipped to the last 30 minutes');
});

test('test runs: passed/total over units and suites, failures parsed, kind named', () => {
  const s = A.runSummary({
    project: 'hollow-game', state: 'failed', seconds: 400, copies: ['agent:a'], report: { markdown: 'x.md' },
    games: [{ project: 'hollow-game', units: { passed: 26, failed: 0 }, suites: { passed: 16, failed: 2 }, failures: ['FAIL Shop > BuyItem [Server] (0.5s): cash 100, expected 150'] }],
  });
  assert.deepEqual([s.name, s.kind, s.passed, s.total, s.failed, s.units, s.suites], ['hollow-game', 'release check', 42, 44, 2, 26, 18]);
  assert.deepEqual(s.failures, [{ name: 'Shop > BuyItem', why: 'cash 100, expected 150' }]);
  const aside = A.runSummary({ project: 'dig', state: 'passed', games: [{ project: 'dig', units: null, suites: { passed: 3, failed: 0, skipped: 2, known_red: 1 }, failures: [] }] });
  assert.deepEqual([aside.passed, aside.total, aside.skipped, aside.knownRed], [3, 3, 2, 1], 'never counted as passes');
  assert.equal(A.took(400), '6 min 40 s');
  assert.equal(A.runSummary({ project: 'dig', state: 'failed', games: [{ project: 'dig', units: null, suites: null, failures: [], error: 'no harness' }] }).failures[0].why, 'no harness');
});

test('/api/activity and /api/history mark read-only calls; /api/playtests says when idle copies close', async () => {
  const g = await startGateway([mockMachine('win')]);
  try {
    await g.call('list_roblox_studios', { intent: 'See the Studios' });
    const entries = (await g.api('GET', '/activity')).body.entries;
    const listed = entries.find((e) => e.type === 'call' && e.tool === 'list_roblox_studios');
    assert.equal(listed?.readOnly, true);
    const calls = (await g.api('GET', '/history')).body.calls;
    assert.ok(calls.length && calls.every((c) => typeof c.readOnly === 'boolean'));
    const pt = await g.api('GET', '/playtests');
    assert.equal(pt.body.idleCloseMinutes, 10, 'testCopies.idleCloseMinutes, its default');
    // ?only=copies: what the Activity lanes read every 3 s, without the whole log filtered into a timeline.
    const lite = await g.api('GET', '/playtests?only=copies');
    assert.deepEqual(Object.keys(lite.body).sort(), ['copies', 'idleCloseMinutes']);
  } finally {
    await g.close();
  }
});

test("the user's own window buttons show as You, among the changes; a failed one is marked failed", () => {
  const entries = [
    { kind: 'event', type: 'studio-action', by: 'you', machine: 'win', studio: 'win:harbor', message: 'Saved Hollow Game', at: '2026-12-05T10:00:00.000Z' },
    { kind: 'event', type: 'studio-action', by: 'you', machine: 'win', studio: 'win:harbor', message: 'Could not stop Hollow Game: a playtest', failed: true, at: '2026-12-05T10:01:00.000Z' },
  ];
  const rows = A.feedRows(entries, { filter: 'changes' }, { machines: new Map([['win', 'Windows PC']]), studios: new Map([['win:harbor', 'Hollow Game']]) });
  assert.deepEqual(rows.map((r) => [r.who, r.text, r.failed]), [['Dashboard', 'Could not stop Hollow Game: a playtest', true], ['Dashboard', 'Saved Hollow Game', false]]);
});

test('app-error events show as App with the error style and count under failed', () => {
  const entries = [
    { kind: 'event', type: 'app-error', machine: 'agent', message: "The app on 'agent' hit an error: TimeoutError", at: '2026-12-05T10:02:00.000Z' },
  ];
  const labels = { machines: new Map([['agent', "Alex's MacBook"]]), studios: new Map() };
  const all = A.feedRows(entries, { filter: 'all' }, labels);
  assert.deepEqual(all.map((r) => [r.who, r.where, r.failed]), [['App', ["Alex's MacBook"], true]]);
  assert.equal(A.feedRows(entries, { filter: 'failed' }, labels).length, 1);
  assert.equal(A.feedCounts(entries).failed, 1);
});

test('a stale tab refused for its token is logged quietly under System, never Needs you (QA 2026-12-06: 24 of them filled Needs you)', async () => {
  const g = await startGateway([mockMachine('win')]);
  try {
    assert.equal((await g.api('GET', '/keys', undefined, { as: null })).status, 401);
    const { body } = await g.api('GET', '/activity');
    const refused = body.entries.filter((e) => e.kind === 'decision' && /no valid admin or device token/.test(e.summary));
    assert.ok(refused.length >= 1, 'the refusal is still logged');
    for (const e of refused) {
      assert.equal(A.isNeedsYou(e), false, 'not Needs you');
      assert.equal(A.isSystemNoise(e), true, 'under System');
    }
    // Another refusal still needs Alex.
    assert.equal(A.isNeedsYou({ kind: 'decision', action: 'refuse', rule: 'rojo.maySync', summary: "Refused Rojo sync of 'p' on 'agent': Studios there may not sync" }), true);
  } finally { await g.close(); }
});

test("Activity's links back carry the filter you were on: no jump sets a fixed '#/activity' return (QA 2026-12-06: the Playtests strip lost ?filter=all)", async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../dashboard/views/activity.js', import.meta.url), 'utf8');
  const jumps = src.split('\n').filter((line) => line.includes('ctx.jumpTo('));
  assert.ok(jumps.length >= 3, 'the view still links to Devices and Settings');
  for (const j of jumps) assert.match(j, /fromHash: location\.hash/, j);
});

test('Needs you holds only what the user can act on, never an agent\'s own mistake', () => {
  const needs = (/** @type {*} */ e) => A.isNeedsYou(e);
  assert.equal(needs({ kind: 'event', type: 'call', tool: 'execute_luau', isError: true, fault: 'yours' }), false, "an agent's failed call");
  assert.equal(needs({ kind: 'event', type: 'call', tool: 'upload_images', isError: true, fault: 'user' }), false, 'a call the user already declined');
  assert.equal(needs({ kind: 'event', type: 'app-error', message: 'TimeoutError' }), false, 'an app error');
  assert.equal(needs({ kind: 'decision', action: 'refuse', constant: 'transfer.TRANSFER_INSERT_STRICT_PATHS', summary: "Refused insert_instance: 'x.rbxm' is not a full path" }), false, 'a refusal fixed in code');
  assert.equal(needs({ kind: 'decision', action: 'refuse', rule: 'machines.enabled', summary: "Refused gateway_restart: no machine is named 'nope'", detail: { known: false } }), false, 'a wrong machine name');
  assert.equal(needs({ kind: 'decision', action: 'hold', rule: 'studio.launch.gapMs', summary: 'Held launch 12 s, 2 waiting' }), false, 'a routine wait');
  assert.equal(needs({ kind: 'decision', action: 'refuse', rule: 'tools.disabled', summary: "Refused 'start_stop_play': it is turned off" }), true, 'a setting that said no');
  assert.equal(needs({ kind: 'decision', action: 'hold', rule: 'screening.promptFile', summary: 'Upload request #4 waits for a person' }), true, 'an upload a setting holds');
  for (const ref of A.USER_FIXES) {
    assert.ok(constant(ref), ref); // throws on a constant that is gone
    assert.equal(needs({ kind: 'decision', action: 'other', constant: ref, summary: '' }), true, ref);
  }
});

test("a failed Play call does not turn a lane to Play", () => {
  const now = Date.now();
  const copy = { target: 'agent:alley', machine: 'agent', openedAt: at(20 * MIN, now), lastUsedAt: at(1 * MIN, now), state: 'open' };
  const lane = A.laneOf(copy, [{ kind: 'event', type: 'call', tool: 'start_stop_play', isError: true, studio: 'agent:alley', at: at(2 * MIN, now) }], {}, now, 10);
  assert.deepEqual(lane.segs.map((s) => s.kind), ['edit']);
});

test('Problems: one row per problem with its count, machine names, and what the reporter used; the machine and search filters hold', () => {
  const labels = A.labelsFrom({ machines: [{ id: 'win', label: 'Windows PC' }, { id: 'igloo', label: 'Igloo' }], studios: [{ id: 'win:harbor', place: { name: 'Hollow Game' } }] });
  const now = Date.now();
  const problems = { reports: [
    { id: 'a', text: 'The copy never opened', tool: 'open_test_copy', machine: 'igloo', studio: 'igloo:gone', client: 'Claude Code', via: 'igloo', gateway: '3.0.2', app: '3.0.1', at: at(30 * MIN, now), lastAt: at(MIN, now), count: 3 },
    { id: 'b', text: 'It hung', machine: 'win', studio: 'win:harbor', client: 'Codex', gateway: '3.0.2', app: '3.0.2', at: at(5 * MIN, now), lastAt: at(5 * MIN, now), count: 1 },
  ] };
  const [a, b] = A.problemRows(problems, {}, labels);
  assert.deepEqual([a.who, a.machineLabel, a.studio, a.times, a.facts, Boolean(a.since)], ['Claude Code · Igloo', 'Igloo', null, 3, 'Tool: open_test_copy · Gateway 3.0.2 · app 3.0.1', true], 'a window that is gone is not linked');
  assert.deepEqual([b.who, b.place, b.studio, b.facts, b.since], ['Codex', 'Hollow Game', 'win:harbor', 'Gateway 3.0.2', null]);
  assert.deepEqual(A.problemRows(problems, { machine: 'win' }, labels).map((r) => r.id), ['b']);
  assert.deepEqual(A.problemRows(problems, { search: 'open_test' }, labels).map((r) => r.id), ['a']);
  assert.deepEqual(A.problemRows(null), []);
  // The serious failures sit among them by time, with what was logged behind the row when the text does not say it.
  const failures = [{ id: 'f', kind: 'memory', title: 'Out of memory', text: 'Igloo ran out of memory.', detail: 'RangeError: Failed to allocate memory', machine: 'igloo', at: at(2 * MIN, now) }, { id: 'g', kind: 'file', title: 'x', text: 'Could not read a file.', detail: 'Could not read a file.', machine: 'win', at: at(9 * MIN, now) }];
  const rows = A.problemRows({ ...problems, failures }, {}, labels);
  assert.deepEqual(rows.map((r) => r.id), ['a', 'f', 'b', 'g']);
  assert.deepEqual([rows[1].who, rows[1].machineLabel, rows[1].facts, rows[3].facts], ['Gateway', 'Igloo', 'RangeError: Failed to allocate memory', '']);
});

test("Open setting goes to the page Settings itself shows the setting on", async () => {
  const S = await import('../dashboard/views/settings.js');
  const g = await startGateway([mockMachine('win')]);
  try {
    const { rules } = (await g.api('GET', '/settings')).body;
    const placed = S.placeRules(rules);
    for (const r of rules) {
      const hash = S.settingRoute(r.id, { rules });
      if (r.scopes.includes('global')) assert.equal(hash, `#/settings/${placed.global.get(r.id) ?? 'general'}?highlight=${encodeURIComponent(r.id)}`, r.id);
      if (placed.machine.has(r.id)) assert.equal(S.settingRoute(r.id, { rules, machine: 'win' }), `#/settings/machine/win?highlight=${encodeURIComponent(r.id)}`, r.id);
    }
    const has = (/** @type {string} */ id, /** @type {string} */ page, machine = null) => assert.equal(S.settingRoute(id, { rules, machine }).split('?')[0], `#/settings/${page}`, id);
    has('data.images.keepDays', 'storage'); has('network.port', 'network'); has('playtests.scripted.maxClients', 'agents');
    has('transfer.insert.allowedFolders', 'agents'); has('rojo.maySync', 'machine/win', 'win'); has('uploads.locked', 'uploads', 'win');
    has('app.notify.overload', 'general', 'win'); // each app's own, on no machine's page
    assert.equal(S.settingRoute('gone.setting', { rules }), '#/settings');
  } finally { await g.close(); }
});
