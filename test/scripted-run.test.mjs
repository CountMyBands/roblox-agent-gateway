// run_playtest (src/features/scripted) against fakes: a game repo in a temp dir, a fake test-copies feature, a fake
// playtests feature and a fake forward that answers the harness protocol. Covers one run from open to close, runs in
// the background, the line for a copy and the machines it spreads over, multi-client tests, suites and units that lose
// their answer, lost copies, overrides, cancelling, what counts as a pass, and the harness helpers. Nothing touches a
// real machine or a file outside a temp dir.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import playtestRules from '../src/rules/catalog/playtests.js';
import { caseKind, caseLine, discoverTests, injectLuau, logLuau, multiCleanLuau, multiPollLuau, multiStartLuau, overridesLuau, pollLuau, readSettingsLuau, readyLuau, requestLuau, suiteClients, suiteNames, summarize, unitLuau, unitPollLuau, checkSourcesLuau, wireReadLuau, wireSampleLuau, wireStateLuau } from '../src/features/scripted/harness.js';
import { answerLines, compactAnswer, verdictIsError, verdictOf } from '../src/features/scripted/answer.js';
import { parseOverrides } from '../src/features/scripted/overrides.js';
import { PLAYTESTS_SCRIPTED_TOKEN_RENEW_EARLIEST_MS, PLAYTESTS_SCRIPTED_TOKEN_RENEW_LATEST_MS, PLAYTESTS_SCRIPTED_NOT_RUN_TEXT, PLAYTESTS_SCRIPTED_CLIENTS_NEVER_CONNECTED_TEXT, PLAYTESTS_SCRIPTED_OPEN_GAP_MS, PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS, PLAYTESTS_SCRIPTED_TURN_WAIT_SECONDS, PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS, PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS, PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_GRACE_MS, PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_POLL_MS, PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS, PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS, PLAYTESTS_SCRIPTED_STRANDED_RETRY_MS, PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS, PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES, PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS, PLAYTESTS_SCRIPTED_QUOTE_CHARS, PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS, PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES, PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES, PLAYTESTS_SCRIPTED_COPY_LOST_TEXT, PLAYTESTS_SCRIPTED_COPY_LOST_NOT_RUN_TEXT, PLAYTESTS_SCRIPTED_NOTHING_MAPPED_TEXT, PLAYTESTS_SCRIPTED_SOURCES_WAIT_SECONDS } from '../src/constants/playtests.js';
import { HEALTH_END_CALLS_ON_STUDIO_DISCONNECT_TEXT, HEALTH_MARKED_UNRESPONSIVE_TEXT } from '../src/constants/health.js';
import { AGENT_TEXT_REFUSALS_CALL_TIMED_OUT } from '../src/constants/agentText.js';
import { fill } from '../src/core/text.js';
import { makeRepo, oneProject, setup, text, textOf, tmp, until } from './scripted-fakes.mjs';

/** A setting's default. */
const defaultOf = (/** @type {string} */ id) => Number(playtestRules.find((r) => r.id === id)?.default);
const MAX_COPIES = defaultOf('playtests.scripted.maxCopiesPerRun');

test('run_playtest: units in Edit, then suites in Play, in a fresh copy that is closed after', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({ projects });
  const { result, value } = await s.run({ project: 'Game' });
  assert.equal(result.isError, false, textOf(result));
  assert.equal(value.ok, true);
  assert.deepEqual(value.project, { id: 'p1', name: 'Game' });
  assert.equal(value.units.passed, 2);
  assert.equal(value.units.failed, 0);
  assert.equal(value.units.lines, undefined, 'lines only with verbose');
  assert.equal(value.suites.passed, 2);
  assert.deepEqual(value.errors, ['Server: boom']);
  // Which code was tested, and that every side of the copy had it.
  const { hash, taken_at: takenAt, seconds, ...code } = value.code;
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.ok(Date.parse(takenAt) > 0);
  assert.deepEqual(Object.keys(seconds), ['freeze', 'list']);
  assert.deepEqual(code, {
    source: 'folder', what: 'the project folder as it was when the run started', files: 9, mb: 0, note: PLAYTESTS_SCRIPTED_NOTHING_MAPPED_TEXT,
    checked: { copies: 1, before_play: { confirmed: 7 }, server: { confirmed: 7 }, clients: { confirmed: 7 } },
  });
  assert.equal(value.copies.length, 1);
  assert.equal(value.copies[0].target_studio_id, 'agent:copy1');
  for (const k of ['open', 'inject', 'units', 'boot', 'suites']) assert.equal(typeof value.copies[0].timing[k], 'number', k);
  assert.equal(value.copies[0].timing.stop, undefined, 'the last Play stop runs after the answer (E1)');

  const order = s.calls.map((c) => c.tool);
  assert.deepEqual(order, ['open_test_copy', 'inject', 'units', 'unitsPoll', 'unitsAck', 'wait_for_playtest', 'start_stop_play', 'ready', 'request', 'poll', 'request', 'poll', 'log', 'log', 'start_stop_play', 'close_studio']);
  // One request per suite in the Play session (PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS is each suite's own).
  assert.deepEqual(s.calls.filter((c) => c.tool === 'request').map((c) => JSON.parse(/\[(=*)\[\n([\s\S]*?)\]\1\]/.exec(c.args.code)[2])), [['Hud'], ['Round']]);
  const open = s.calls[0];
  // The copy is named with the agent's intent (Alex, 2026-12-05), never "run_playtest Game".
  assert.deepEqual(open.args, { project: 'p1', purpose: 'Check the round flow' });
  assert.equal(open.callCtx.intent, 'Check the round flow');
  assert.equal(s.calls.find((c) => c.tool === 'inject').datamodel, 'Edit');
  assert.equal(s.calls.find((c) => c.tool === 'units').datamodel, 'Edit');
  assert.equal(s.calls.find((c) => c.tool === 'ready').datamodel, 'Server');
  assert.deepEqual(s.calls.filter((c) => c.tool === 'log').map((c) => c.datamodel), ['Server', 'Client']);
  assert.deepEqual(s.calls.find((c) => c.tool === 'wait_for_playtest').args, { target_studio_id: 'agent:copy1', label: 'run_playtest Game', wait_seconds: PLAYTESTS_SCRIPTED_TURN_WAIT_SECONDS });
  assert.ok(s.calls.filter((c) => c.tool === 'start_stop_play').every((c) => c.hasForward), 'start_stop_play gets a forward');
  assert.deepEqual(s.sent.get('agent:copy1').names, ['Round'], 'the last request: the session\'s last suite');
  assert.deepEqual(s.closed, ['agent:copy1']);
  assert.ok(s.calls.find((c) => c.tool === 'inject').timeoutMs > 0, 'each luau call carries its own limit');

  // The close is an Activity line; no copy is ever kept or handed on.
  const close = s.activity.list().find((e) => e.kind === 'event' && /^Closing agent:copy1/.test(e.message ?? ''));
  assert.equal(close.studio, 'agent:copy1');
  assert.equal(value.kept_warm, undefined);
  assert.equal(s.feature.summary().running, 0, 'its slot is free once the close is confirmed');
});

test('run_playtest: copies spreads suites, units on the first copy only, launches spaced by the open gap', async () => {
  const { projects } = oneProject(tmp(), { serverSuites: ['A', 'B', 'C'], clientSuites: ['D'] });
  const s = setup({ projects });
  const { value } = await s.run({ project: 'Game', copies: 9 });
  assert.equal(value.ok, true);
  assert.equal(value.copies.length, MAX_COPIES, 'capped at the most copies at once');
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy').length, MAX_COPIES);
  assert.equal(s.calls.filter((c) => c.tool === 'units').length, 1);
  assert.equal(s.calls.find((c) => c.tool === 'units').target, 'agent:copy1');
  assert.deepEqual(s.calls.filter((c) => c.tool === 'request').map((c) => JSON.parse(/\[(=*)\[\n([\s\S]*?)\]\1\]/.exec(c.args.code)[2])).flat().sort(), ['A', 'B', 'C', 'D']);
  assert.equal(value.suites.passed, 4);
  assert.equal(s.closed.length, MAX_COPIES);
  // Every launch after the first waited out the gap, as a hold Decision.
  assert.equal(s.sleeps.length, MAX_COPIES - 1);
  assert.ok(s.sleeps.every((ms) => ms > 0 && ms <= PLAYTESTS_SCRIPTED_OPEN_GAP_MS));
  const holds = s.activity.list().filter((e) => e.kind === 'decision' && e.constant === 'playtests.PLAYTESTS_SCRIPTED_OPEN_GAP_MS');
  assert.equal(holds.length, MAX_COPIES - 1);
  assert.equal(s.feature.summary().running, 0, 'every slot given back');
});

test('run_playtest: failing cases make ok false and keep their lines; console errors and timings come back', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({
    projects,
    studio: (kind, target) => {
      if (kind !== 'poll') return undefined;
      const { id, names: [name] } = s.sent.get(target);
      return JSON.stringify({ Id: id, Ok: true, Result: name === 'Round'
        ? { Ok: true, Seconds: 1, Cases: [{ Suite: 'Round', Case: 'starts', Status: 'pass', Seconds: 1 }] }
        : { Ok: false, Seconds: 1, Cases: [{ Suite: 'Hud', Case: 'shows timer', Status: 'fail', Seconds: 0.5, Side: 'Client', Message: 'expected 10\nstack line', Metrics: { Phase: 'Intermission' } }] } });
    },
  });
  const { result, value, shown } = await s.run({ project: 'Game' });
  // D1: a run whose tests failed is the tests' answer, not an error; the agent reads the failing line first.
  assert.equal(result.isError, false);
  assert.equal(shown.verdict, 'failed');
  assert.match(shown.lines[0], /^FAIL Hud > shows timer \[Client\] \(0\.5s\) Phase=Intermission: expected 10\nexpected 10\nstack line$/);
  assert.equal(value.ok, false);
  assert.equal(value.suites.failed, 1);
  assert.equal(value.suites.failures[0].line, 'FAIL Hud > shows timer [Client] (0.5s) Phase=Intermission: expected 10');
  assert.equal(value.suites.failures[0].trace, 'expected 10\nstack line');
  assert.equal(value.suites.lines.length, 2, 'a failing part keeps every line');
  assert.deepEqual(s.closed, ['agent:copy1']);
});

test('run_playtest: a harness that never gets ready fails the suites, still stops Play and closes the copy', async () => {
  const { projects } = oneProject(tmp());
  let t = Date.parse('2026-12-04T10:00:00Z');
  const s = setup({ projects, now: () => (t += 30_000), studio: (kind) => (kind === 'ready' ? 'WAITING folder=true player=false ready=nil character=false' : undefined) });
  const { value } = await s.run({ project: 'Game', suites: ['Round'], unit: false });
  assert.equal(value.ok, false);
  assert.equal(value.suites.failed, 1);
  assert.match(value.suites.failures[0].line, /\(harness\) > \(boot\).*not ready.*WAITING folder=true/);
  const order = s.calls.map((c) => c.tool);
  assert.ok(!order.includes('request'), 'no suite request without a ready harness');
  assert.equal(order.at(-2), 'start_stop_play');
  assert.equal(s.calls.at(-2).args.is_start, false);
  assert.equal(order.at(-1), 'close_studio');
  assert.ok(s.activity.list().some((e) => e.kind === 'decision' && e.constant === 'playtests.PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS'));
});

test('run_playtest: a turn not granted, a Play start that fails and a bad inject end the run with an error', async () => {
  const { projects } = oneProject(tmp());
  const waiting = setup({ projects, turn: () => text({ ok: true, status: 'waiting', ticket: 'pt_9', position: 2 }) });
  const w = await waiting.run({ project: 'Game', suites: ['Round'], unit: false });
  assert.equal(w.value.ok, false);
  assert.match(w.value.error, /playtest turn was not granted/);
  assert.equal(waiting.calls.filter((c) => c.tool === 'wait_for_playtest').length, 4, 'the first ask and three more');
  assert.equal(waiting.calls[2].args.ticket, undefined);
  assert.equal(waiting.calls[3].args.ticket, 'pt_9');
  assert.deepEqual(waiting.closed, ['agent:copy1']);

  const badInject = setup({ projects, studio: (kind) => (kind === 'inject' ? 'ERROR no PlayTest folder with a Service module' : undefined) });
  const b = await badInject.run({ project: 'Game' });
  assert.equal(b.value.ok, false);
  assert.match(b.value.error, /writing the tests into the copy failed: ERROR no PlayTest folder/);
  assert.ok(!badInject.calls.some((c) => c.tool === 'units'));
  assert.deepEqual(badInject.closed, ['agent:copy1']);
});

/** Lets background work (a stranded copy's retries, on the tests' instant sleep) run until cond holds. @param {() => boolean} cond */
async function settled(cond) {
  for (const by = Date.now() + 60_000; !cond() && Date.now() < by;) await new Promise((resolve) => setImmediate(resolve)); // not-a-rule: test polling bound
  return cond();
}

test('run_playtest: a copy its run could not stop and close (the machine link dropped) is stopped and closed once the link is back, not left in Play', async () => {
  const { projects } = oneProject(tmp());
  // The link drops during the suites; it is back after the run has given up on the copy twice more.
  let linkUp = false;
  let closeTries = 0;
  const dropped = text("Target 'agent:copy1' on machine 'agent' could not run 'start_stop_play': MCP error -32000: Connection closed", true);
  const s = setup({
    projects,
    machines: () => ['agent', 'spare'],
    // Only the first copy's machine drops; its suite runs again in a copy on the other (PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES).
    studio: (kind, target) => (kind === 'poll' && target === 'agent:copy1' ? text("could not run 'execute_luau': MCP error -32000: Connection closed", true) : undefined),
    stopPlay: (target) => (linkUp || target !== 'agent:copy1' ? undefined : dropped),
    close: (target) => {
      if (target !== 'agent:copy1') return undefined;
      closeTries += 1;
      if (closeTries >= 3) linkUp = true; // the machine reconnects while the run keeps trying
      return linkUp ? undefined : { ok: false, status: 'refused', reason: 'playtest_running', error: 'An agent (run_playtest Game) holds a playtest turn there' };
    },
  });
  const { value } = await s.run({ project: 'Game', unit: false });
  assert.equal(value.ok, true, 'the suite ran again on the other machine');
  assert.ok((value.notes ?? []).some((n) => /ran again on 'spare' after the copy on 'agent' stopped answering .*Connection closed/.test(n)), JSON.stringify(value.notes));
  // The close fake refuses until the link is back, so a close of agent:copy1 can only land once it is.
  assert.ok(s.activity.list().some((e) => e.type === 'run-playtest' && /agent:copy1 .*could not be stopped and closed.*trying again every 30 s/.test(e.message)));

  assert.ok(await settled(() => s.closed.includes('agent:copy1')), 'closed once the link was back');
  // No Play stop as the copy is lost (it can't answer one); every retry after stops Play first, then closes: the copy
  // can't close while a playtest turn is held there.
  const tail = s.calls.filter((c) => (c.tool === 'start_stop_play' || c.tool === 'close_studio') && c.args.target_studio_id === 'agent:copy1').map((c) => (c.tool === 'close_studio' ? 'close' : c.args.is_start ? 'start' : 'stop'));
  assert.deepEqual(tail, ['start', 'close', 'stop', 'close', 'stop', 'close']);
  assert.ok(s.sleeps.filter((ms) => ms === PLAYTESTS_SCRIPTED_STRANDED_RETRY_MS).length >= 2);
  const done = s.activity.list().find((e) => e.kind === 'decision' && e.constant === 'playtests.PLAYTESTS_SCRIPTED_STRANDED_RETRY_MS');
  assert.ok(done, 'the late close is recorded');
  assert.match(done.summary, /Closed agent:copy1 .* on try 2: the run could not stop and close it when it ended/);
});

test('run_playtest: a copy that does not open is reported and nothing is closed', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({ projects, open: async () => ({ ok: false, error: "Playtests are not allowed on 'win'." }) });
  const { value } = await s.run({ project: 'Game' });
  assert.equal(value.ok, false);
  assert.match(value.error, /could not open a test copy: Playtests are not allowed/);
  assert.deepEqual(s.closed, []);
  assert.equal(s.feature.summary().running, 0);

  const starting = setup({ projects, open: async () => ({ ok: false, opened: { ok: false, status: 'starting', target_studio_id: 'agent:slow', message: 'still loading' } }) });
  const r = await starting.run({ project: 'Game' });
  assert.match(r.value.error, /still loading/);
  assert.deepEqual(starting.closed, ['agent:slow'], 'a window the run cannot use is closed at once, never left behind');
});

// ------------------------------------------------------------ background runs (async)

test('run_playtest runs in the background by default: the call answers once a copy is opening, the run goes on, result_of collects it', async () => {
  const { projects } = oneProject(tmp());
  let release;
  const gate = new Promise((r) => { release = r; });
  // result_of's wait is the test's clock: it ends when the test says so.
  let tick;
  const s = setup({ projects, turn: async () => { await gate; return text({ ok: true, status: 'granted', ticket: 'pt_1' }); } });
  s.feature.setHooks({ sleep: () => new Promise((r) => { tick = r; }) });
  const said = [];
  const started = await s.feature.tools[0].handler({ project: 'Game' }, { intent: 'Check the round flow', session: 'sess-C', progress: (t) => said.push(t) });
  const first = JSON.parse(textOf(started));
  assert.equal(started.isError, false);
  assert.match(first.run, /^run_id\d+$/);
  assert.equal(first.state, 'opening', 'answered as soon as the copy started opening');
  assert.match(first.next, /^Running in the background\. Do your other work first\. When you have nothing else to do, block on playtest_result \{run: 'run_id\d+'\}: it waits up to 300 s/);
  assert.deepEqual(s.feature.detached(), [`run_playtest Game (${first.run}, started ${s.feature.runs.list()[0].startedAt.slice(11, 16)}Z)`], 'a pending update waits for it by name');

  // The run went on without its caller: it reached the Play turn. Its progress no longer goes to the call that answered.
  await until(() => s.calls.some((c) => c.tool === 'wait_for_playtest'));
  const before = said.length;
  const mid = s.feature.tools[0].handler({ project: 'Game', result_of: first.run }, { progress: (t) => said.push(`collect: ${t}`) });
  await until(() => tick);
  assert.ok(said.slice(before).every((l) => l.startsWith('collect: ')), 'a waiting collect call gets the run\'s progress, the finished call none');
  tick();
  const waited = JSON.parse(textOf(await mid));
  assert.equal(waited.state, 'running', 'after its wait, result_of answers the state');
  assert.match(waited.doing, /waiting for a Play turn on agent:copy1/);

  // Collecting while it ends: the answer comes back as soon as the run is done.
  tick = null;
  const last = s.feature.tools[0].handler({ project: 'Game', result_of: 'last' }, { session: 'sess-C' });
  await until(() => tick);
  release();
  const done = await last;
  const value = JSON.parse(textOf(done));
  assert.equal(done.isError, false);
  assert.equal(value.run, first.run);
  assert.equal(value.state, 'passed');
  assert.equal(value.suites.passed, 2);
  assert.deepEqual(s.closed, ['agent:copy1'], 'the copy was closed by the run itself');
  assert.deepEqual(s.feature.detached(), []);
});

// ------------------------------------------------------------ the line for a copy

test('run_playtest waits its turn: a freed slot passes to the first run in line, and each queued run shows its place and an estimated wait', async () => {
  const { projects } = oneProject(tmp());
  const gates = [];
  let free = false;
  const s = setup({ projects, turn: async () => { if (!free) await new Promise((r) => gates.push(r)); return text({ ok: true, status: 'granted', ticket: 'pt_1' }); } });
  const going = [0, 1, 2].map((i) => s.run({ project: 'Game', copies: 1 }, { intent: `run ${i}` }));
  await until(() => gates.length === 3);
  const start = async (intent) => JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game' }, { intent })));
  const a = await start('A');
  const b = await start('B');
  assert.equal(a.state, 'queued');
  assert.deepEqual(a.queue, { position: 1, estimatedWaitSeconds: 180 }, 'next in line: one round of copies, 180 s before any copy finished');
  assert.deepEqual(b.queue, { position: 2, estimatedWaitSeconds: 180 });
  assert.match(b.doing, /^waiting in line for a test copy: 1 ahead, about 3 min; 3 of 3 in use \(3 open\)$/);
  assert.equal(s.feature.summary().inLine, 2);

  // Run 0 ends: its slot goes to A, the first in line, never to a run arriving later.
  gates[0]();
  await until(() => s.calls.filter((c) => c.tool === 'open_test_copy').length === 4);
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy')[3].args.purpose, 'A');
  const bNow = JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', result_of: b.run }, {})));
  assert.equal(bNow.state, 'queued');
  assert.equal(bNow.queue.position, 1, 'B moved up');
  assert.equal(s.feature.summary().running, 3, 'the slot passed on: still three copies at once');

  free = true;
  for (const g of gates.splice(0)) g();
  for (const r of await Promise.all(going)) assert.equal(r.value.ok, true);
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  assert.equal(s.feature.summary().running, 0);
  assert.deepEqual(s.feature.runs.list().slice(0, 2).map((r) => [r.intent, r.state]), [['B', 'passed'], ['A', 'passed']]);
});

test('copies: n spreads suites only over slots free now; while anyone waits in line a game\'s suites share one copy, with a longer suite limit (PLAYTESTS_SCRIPTED_SPLIT_ONLY_INTO_FREE_SLOTS)', async () => {
  const { projects } = oneProject(tmp(), { serverSuites: ['A', 'B', 'C'], clientSuites: ['D'] });
  const gates = new Map();
  let free = false;
  const s = setup({ projects, turn: async (args) => { if (!free) await new Promise((r) => gates.set(args.target_studio_id, r)); return text({ ok: true, status: 'granted', ticket: 'pt_1' }); } });
  const start = async (args, intent) => JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', unit: false, ...args }, { intent })));
  // One copy busy, two slots free: copies: 3 gets two.
  await start({ suites: ['A'] }, 'busy');
  await until(() => gates.size === 1);
  const two = await start({ copies: 3 }, 'two');
  await until(() => gates.size === 3);
  assert.equal(s.feature.summary().running, 3);
  // Every slot taken: the next asks for 3 and gets 1 (it waits for it); one more, with that one in line, gets 1 too.
  const full = await start({ copies: 3 }, 'full');
  const behind = await start({ copies: 3 }, 'behind');
  assert.equal(full.state, 'queued');
  const packs = s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_SPLIT_ONLY_INTO_FREE_SLOTS');
  assert.deepEqual(packs.map((e) => [e.detail.asked, e.detail.copies]), [[3, 2], [3, 1], [3, 1]]);
  assert.match(packs[0].summary, /4 suites in 2 copies, not the 3 asked, each copy's share in a Play session of its own: only 2 of 3 scripted copy slots were free$/);
  assert.match(packs[2].summary, /4 suites in 1 copy, not the 3 asked, each copy's share in a Play session of its own: the playtest machines were busy \(1 waiting in line\)$/);

  free = true;
  for (const go of gates.values()) go();
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  const answer = async (run) => JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', result_of: run.run }, {})));
  const a2 = await answer(two);
  assert.equal(a2.copies.length, 2);
  assert.equal(a2.suites.passed, 4);
  const a3 = await answer(behind);
  assert.equal(a3.copies.length, 1);
  assert.equal(a3.suites.passed, 4, 'every suite ran, in one copy');
  assert.equal(a3.packed, true);
  assert.equal(a3.packed_note, 'Ran in 1 copy instead of 3 because the playtest machines were busy (1 waiting in line); the suites meant for each of the 3 copies still ran in a fresh Play session of their own, one after another.');
  // Jungle Base keeps stateful suites apart with copies: each share got a Play session of its own (started, then stopped).
  const behindTarget = a3.copies[0].target_studio_id;
  const plays = s.calls.filter((c) => c.tool === 'start_stop_play' && c.args.target_studio_id === behindTarget).map((c) => (c.args.is_start ? 'start' : 'stop'));
  assert.deepEqual(plays, ['start', 'stop', 'start', 'stop', 'start', 'stop']);
  const requested = s.calls.filter((c) => c.tool === 'request' && c.target === behindTarget).map((c) => JSON.parse(/\[(=*)\[\n([\s\S]*?)\]\1\]/.exec(c.args.code)[2]));
  assert.deepEqual(requested, [['A'], ['D'], ['B'], ['C']], 'the suites each of the 3 copies would have run, one session each (A and D together), one request per suite');
  assert.equal((await answer(full)).copies.length, 1);
  // Line empty and slots free: as many copies as asked.
  const t = setup({ projects });
  const { value } = await t.run({ project: 'Game', copies: 3, unit: false });
  assert.equal(value.copies.length, 3);
  assert.equal(value.packed, undefined);
});

// run_5d159e76 (2026-12-08): a whole-game run packed into one copy gave each Play session about 60 suites and one
// PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS for all of them; every session ran out and no suite there reported.
test('a Play session of many suites sends one request per suite, each with its own limit: suites that together take far longer than the limit all report', async () => {
  const names = ['A', 'B', 'C', 'D', 'E', 'F'];
  const { projects } = oneProject(tmp(), { serverSuites: names, clientSuites: [] });
  const LIMIT = PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS;
  let t = Date.parse('2026-12-08T07:00:00Z');
  const asked = new Map(); // target -> when its request was sent and how many suites it named
  const s = setup({
    projects, now: () => t,
    // The game runs a request's suites one after another, each half the limit; a poll waits a quarter of it.
    studio: (kind, target, code) => {
      if (kind === 'request') { asked.set(target, { at: t, count: JSON.parse(/\[(=*)\[\n([\s\S]*?)\]\1\]/.exec(code)[2]).length }); return undefined; }
      if (kind !== 'poll') return undefined;
      t += LIMIT / 4;
      const { at, count } = asked.get(target);
      return t - at < count * LIMIT / 2 ? 'PENDING' : undefined;
    },
  });
  const { value } = await s.run({ project: 'Game', unit: false });
  assert.equal(value.ok, true, JSON.stringify(value.suites));
  assert.equal(value.suites.passed, names.length, 'every suite reported');
  assert.equal(s.calls.filter((c) => c.tool === 'request').length, names.length);
  assert.equal(s.calls.filter((c) => c.tool === 'start_stop_play' && c.args.is_start).length, 1, 'all in one Play session');
  assert.ok(value.copies[0].timing.suites > 2 * LIMIT / 1000, `the session took ${value.copies[0].timing.suites} s, longer than one limit`);
  assert.ok(!s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS'), 'no suite ran out');
});

test('a suite that never answers fails by name; the ones before it keep their results, the ones after it in that Play session are named as not run and never sent', async () => {
  const { projects } = oneProject(tmp(), { serverSuites: ['A', 'B', 'C', 'D'], clientSuites: [] });
  let t = Date.parse('2026-12-08T07:00:00Z');
  const s = setup({
    projects, now: () => t,
    studio: (kind, target) => {
      if (kind !== 'poll' || s.sent.get(target).names[0] !== 'B') return undefined;
      t += 60_000;
      return 'PENDING';
    },
  });
  const { value } = await s.run({ project: 'Game', unit: false });
  assert.equal(value.ok, false);
  assert.equal(value.suites.passed, 1, 'A');
  const limit = PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS / 1000;
  assert.deepEqual(value.suites.failures.map((f) => f.line), [
    `FAIL B > (run) (?s): no answer within ${limit}s`,
    `FAIL C > (not run) (?s): ${fill(PLAYTESTS_SCRIPTED_NOT_RUN_TEXT, { suite: 'B', seconds: limit })}`,
    `FAIL D > (not run) (?s): ${fill(PLAYTESTS_SCRIPTED_NOT_RUN_TEXT, { suite: 'B', seconds: limit })}`,
  ]);
  assert.deepEqual(s.calls.filter((c) => c.tool === 'request').map((c) => JSON.parse(/\[(=*)\[\n([\s\S]*?)\]\1\]/.exec(c.args.code)[2])), [['A'], ['B']], 'nothing sent beside the hung suite');
  const timeout = s.activity.list().find((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS');
  assert.deepEqual(timeout.detail, { suite: 'B', suiteTimeoutMs: PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS, notRun: ['C', 'D'] });
  assert.match(timeout.summary, /B gave no answer within \d+ s; the 2 after it in this Play session are reported as not run$/);
  assert.deepEqual(s.closed, ['agent:copy1'], 'Play stopped and the copy closed as usual');
});

test('the next scripted copy opens once the previous one is launched, not connected; the open gap still spaces them (PLAYTESTS_SCRIPTED_OPEN_CHAIN_UNTIL_LAUNCHED)', async () => {
  const { projects } = oneProject(tmp(), { serverSuites: ['A', 'B', 'C'], clientSuites: [] });
  const connect = [];
  const s = setup({
    projects,
    open: async (_args, _n, callCtx) => {
      callCtx.room.onClaimed();
      await callCtx.room.beforeLaunch();
      callCtx.room.onLaunched();
      await new Promise((r) => connect.push(r)); // the copy connects about a minute later
      return undefined;
    },
  });
  const going = s.run({ project: 'Game', copies: 3, unit: false });
  await until(() => connect.length === 3);
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy').length, 3, 'all three launched while none had connected');
  assert.equal(s.sleeps.length, 2, 'each after the open gap');
  assert.ok(s.sleeps.every((ms) => ms > 0 && ms <= PLAYTESTS_SCRIPTED_OPEN_GAP_MS));
  for (const go of connect) go();
  const { value } = await going;
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(value.copies.length, 3);

  // A copies feature that never says it launched: the launch turn is held until that open ends.
  const held = [];
  const t = setup({ projects, open: async (_args, _n, callCtx) => { await callCtx.room.beforeLaunch(); await new Promise((r) => held.push(r)); return undefined; } });
  const slow = t.run({ project: 'Game', copies: 3, unit: false });
  await until(() => held.length === 1);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(held.length, 1, 'the second launch waits for the first open to end');
  let ended = 0;
  await until(() => { if (held.length) { held.shift()(); ended += 1; } return ended === 3; }, 'the three opens, each after the one before');
  assert.equal((await slow).value.ok, true);
});

// ------------------------------------------------------------ harness helpers

/** A game whose Duel suite asks for two clients (its client half's clients line) beside a solo Round suite. */
function duelProject(root) {
  const made = oneProject(root, { serverSuites: ['Round', 'Duel'], clientSuites: ['Duel'] });
  fs.writeFileSync(path.join(made.repo.client, 'Suites', 'Duel.luau'), '-- Two players: one shoots, the other sees it.\n-- clients = 2\nreturn function(t) end');
  return made;
}

test('a suite with a "-- clients = 2" line plays in a multiplayer test of its own, before the solo suites of the same copy, and each case line names its side', async () => {
  const { projects } = duelProject(tmp());
  const s = setup({ projects });
  const { value } = await s.run({ project: 'Game', unit: false, verbose: true });
  assert.equal(value.ok, true, JSON.stringify(value));
  // One Studio for both: Duel with a server and two clients, then Round solo in the copy itself.
  assert.deepEqual(value.copies.map((c) => [c.target_studio_id, c.clients ?? 1]), [['agent:copy1', 2]]);
  const order = s.calls.map((c) => c.tool);
  assert.ok(order.indexOf('multiClean') < order.indexOf('start_stop_play'), "Play starts once the multiplayer test's Studios are gone");
  assert.deepEqual(s.calls.filter((c) => c.tool === 'start_stop_play' && c.args.is_start).map((c) => c.args.target_studio_id), ['agent:copy1']);
  const { Id, ...request } = s.multi.get('agent:copy1');
  assert.match(Id, /^mc_/);
  assert.deepEqual(request, { Names: ['Duel'], Clients: 2, BootSeconds: PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS / 1000, SuiteSeconds: PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS / 1000, Check: true, CheckSeconds: PLAYTESTS_SCRIPTED_SOURCES_WAIT_SECONDS });
  // In Edit: start, (its server and players up) collect, then (its Studios gone) the gateway's scripts out again.
  assert.deepEqual(s.calls.filter((c) => c.target === 'agent:copy1' && /^multi|^playChildren/.test(c.tool)).map((c) => [c.tool, c.datamodel]), [['multiStart', 'Edit'], ['playChildren', undefined], ['multiPoll', 'Edit'], ['playChildren', undefined], ['multiClean', 'Edit']]);
  assert.equal(s.calls.filter((c) => c.tool === 'stopPlayChildren').length, 0, 'they closed by themselves');
  assert.deepEqual(value.suites.lines.filter((l) => l.includes('Duel')), [
    'PASS Duel > sees the other player [Server] (1s)', 'PASS Duel > sees the other player [Client 1] (1s)', 'PASS Duel > sees the other player [Client 2] (1s)',
  ]);
  assert.ok(value.suites.lines.includes('PASS Round > works (1s)'), 'solo lines stay as they were');
  assert.ok(value.errors.includes('Client 2: oops'), 'each client\'s console errors come back');
  assert.deepEqual(s.closed, ['agent:copy1']);
});

test('runs of the same code sent together play in one copy, each with its own results', async () => {
  const { projects } = oneProject(tmp(), { serverSuites: ['Round', 'Shop'], clientSuites: [] });
  // The first one's copy opens once the second has found it.
  let joined;
  const both = new Promise((r) => { joined = r; });
  const s = setup({ projects, place: () => ({ sha256: 'a' }), open: () => both.then(() => undefined) });
  const progress = (line) => { if (/playing in the copy of run_/.test(line)) joined(); };
  const [round, shop] = (await Promise.all(['Round', 'Shop'].map((name) => s.feature.tools[0].handler({ project: 'Game', suites: [name], verbose: true, async: false }, { progress })))).map((r) => JSON.parse(textOf(r)));
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy').length, 1);
  assert.deepEqual([round.verdict, shop.verdict], ['passed', 'passed'], JSON.stringify([round, shop]));
  const lines = (answer) => s.feature.runs.answer(answer.run).suites.lines;
  assert.deepEqual(lines(round), ['PASS Round > works (1s)']);
  assert.deepEqual(lines(shop), ['PASS Shop > works (1s)']);
});

test('the same tests on the same code and place open no second copy, until the place changes or the call says again', async () => {
  const { projects } = oneProject(tmp(), { serverSuites: ['Round'], clientSuites: [] });
  let sha256 = 'a';
  const s = setup({ projects, place: () => ({ sha256 }) });
  const opened = () => s.calls.filter((c) => c.tool === 'open_test_copy').length;
  const first = (await s.run({ project: 'Game', suites: ['Round'] })).value;
  const second = (await s.run({ project: 'Game', suites: ['Round'] })).value;
  assert.equal(opened(), 1);
  assert.equal(second.repeat_of, first.run);
  assert.equal(second.verdict, 'passed');
  const paired = JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', suites: ['Round'], async: false }, { files: { device: 'igloo' } })));
  assert.equal(paired.repeat_of, first.run);
  assert.ok(paired.code_folder, 'an agent on another PC reads whose folder its own code was in');
  await s.run({ project: 'Game', suites: ['Round'], again: true });
  assert.equal(opened(), 2);
  sha256 = 'b';
  assert.equal((await s.run({ project: 'Game', suites: ['Round'] })).value.repeat_of, undefined);
  assert.equal(opened(), 3);
});

// 2026-12-06 12:57Z: the test copies' idle sweep closed a NetTest copy "unused for 10 min" mid-run: nothing held Play
// in a multi-client copy and the run's own execute_luau polls did not count as use.
test('every call a run makes in its copy restarts the copy\'s idle clock, before and after, so a long multi-client test is never idle-closed', async () => {
  const { projects } = duelProject(tmp());
  let t = Date.parse('2026-12-06T10:00:00Z');
  const s = setup({ projects, now: () => t, studio: (kind) => (kind === 'multiPoll' ? (t += 60_000, 'WAITING') : undefined) });
  await s.run({ project: 'Game', suites: ['Duel'], unit: false });
  const luau = s.calls.map((c, i) => ({ ...c, i })).filter((c) => c.target === 'agent:copy1' && c.args?.code !== undefined);
  const polls = luau.filter((c) => c.tool === 'multiPoll').length;
  assert.ok(polls > 5, `the test ran long enough to be idle-closed (${polls} polls of a minute)`);
  // calls[i] is pushed as the call goes out: a touch with at === i came just before it, one with at === i + 1 just after.
  const mine = s.touches.filter((x) => x.target === 'agent:copy1').map((x) => x.at);
  for (const c of luau) {
    assert.ok(mine.includes(c.i), `a touch before ${c.tool} (call ${c.i})`);
    assert.ok(mine.includes(c.i + 1), `a touch after ${c.tool} (call ${c.i}), before the next call`);
  }
});

// 2026-12-06 12:46Z: NetTest's test server stalled opening the place, started no players, and the copy held every
// scripted slot for 11 minutes. The gateway gives the players PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS, ends the
// test, tries once more, then fails plainly.
/** A copy whose multi-client test stalls (only its server runs) on the tries listed, until its Studios are ended. */
function stallSetup(stallOn) {
  const { projects } = duelProject(tmp());
  let t = Date.parse('2026-12-06T12:46:00Z');
  let starts = 0;
  let stalled = false;
  const ended = '{"Ok":false,"Cases":[{"Suite":"(harness)","Case":"(run)","Side":"Server","Status":"fail","Message":"the multiplayer test ended without a report"}]}';
  const s = setup({
    projects, now: () => t,
    studio: (kind) => {
      if (kind === 'multiStart') { starts++; stalled = stallOn.includes(starts); }
      // Its Studios were ended: the test ends with no report.
      if (kind === 'multiPoll' && stallOn.includes(starts)) { stalled = false; return ended; }
      return undefined;
    },
    // A stalled test: its server alone, a look every PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS. Otherwise the server and both players until it reports.
    children: () => (stalled ? (t += PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS, [701]) : (s.calls.filter((c) => c.tool === 'multiPoll').length < starts ? [801, 802, 803] : [])),
  });
  return { s, starts: () => starts };
}

test('a multi-client test whose players never join is ended after PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS and tried once more', async () => {
  const { s, starts } = stallSetup([1]);
  const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(starts(), 2, 'started twice');
  assert.deepEqual(s.calls.filter((c) => c.tool === 'stopPlayChildren').map((c) => c.pids), [[701]], 'the lone server is ended');
  const join = s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS');
  assert.equal(join.length, 1);
  assert.equal(join[0].action, 'other');
  assert.match(join[0].summary, new RegExp(`Duel: the 2 test players never joined: 1 of the test's 3 Studios \\(a server and 2 players\\) were running ${PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS} s after it started; ended it, trying once more`));
  assert.ok(s.sleeps.includes(PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS));
  assert.equal(s.feature.summary().running, 0, 'every slot back');
});

// run_5d159e76 (2026-12-08): ActionsTwoPlayers' two player Studios opened in Edit and never joined; three Studios
// ran, so the join check called the test joined and it failed 120 s later as "0 of 2 clients had the harness ready".
function connectSetup(answers) {
  const { projects } = duelProject(tmp());
  let t = Date.parse('2026-12-08T07:27:19Z');
  const ended = '{"Ok":false,"Cases":[{"Suite":"(harness)","Case":"(run)","Side":"Server","Status":"fail","Message":"the multiplayer test ended without a report"}]}';
  const looks = [];
  const s = setup({
    projects, now: () => t,
    // The copy's test: its server and two players, as the Studio list shows them (their Studios run either way).
    sessions: (id) => (id === 'agent:copy1' ? [{ target_studio_id: 'agent:srv1', role: 'server' }, { target_studio_id: 'agent:cl1', role: 'client' }, { target_studio_id: 'agent:cl2', role: 'client' }] : []),
    studio: (kind, target) => {
      if (kind === 'players') { looks.push(target); t += PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_POLL_MS; return answers(looks.length); }
      // Its Studios were ended: the test ends with no report.
      if (kind === 'multiPoll' && s.calls.some((c) => c.tool === 'stopPlayChildren')) return ended;
      return undefined;
    },
  });
  return { s, looks };
}

test('a multi-client test whose player Studios run but never connect to its server is untested as never connected, at the join limit, with no second try', async () => {
  const c = connectSetup(() => '0');
  const { value } = await c.s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.ok, false);
  assert.equal(c.s.calls.filter((x) => x.tool === 'multiStart').length, 1, 'never started again');
  assert.ok(c.looks.every((target) => target === 'agent:srv1'), 'the test\'s server was asked');
  const text = fill(PLAYTESTS_SCRIPTED_CLIENTS_NEVER_CONNECTED_TEXT, { connected: 0, clients: 2, seconds: PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS });
  assert.equal(value.suites.not_run[0].line, `NOT RUN (harness) > (join) [Server] (?s): ${text}`);
  assert.deepEqual([value.verdict, value.reason], ['untested', text]);
  const join = c.s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_JOIN_SECONDS');
  assert.deepEqual(join.map((e) => [e.action, e.detail.connected]), [['skip', 0]]);
  assert.match(join[0].summary, /opened but never connected \(opened in Edit\); ended it, so its slots are free$/);
  assert.equal(c.s.calls.filter((x) => x.tool === 'stopPlayChildren').length >= 1, true, 'its Studios ended');
  assert.deepEqual(c.s.closed, ['agent:copy1']);
  assert.equal(c.s.feature.summary().running, 0, 'every slot back');
});

test('a multi-client test that never reports is ended: every Studio it started is closed, and the case fails', async () => {
  const { projects } = duelProject(tmp());
  let t = Date.parse('2026-12-06T10:00:00Z');
  const s = setup({
    projects, now: () => t,
    // The test hangs: no report, and its server and clients never close by themselves.
    studio: (kind) => (kind === 'multiPoll' ? (t += 60_000, 'WAITING') : undefined),
    children: () => [501, 502, 503],
  });
  const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.ok, false);
  assert.match(value.suites.failures[0].line, /^FAIL \(harness\) > \(run\) \[Server\] .*no report from the multi-client test within \d+s/);
  assert.deepEqual(s.calls.filter((c) => c.tool === 'stopPlayChildren').map((c) => c.pids), [[501, 502, 503]]);
  assert.equal(s.sleeps.filter((ms) => ms === PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_POLL_MS).length, Math.ceil(PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_GRACE_MS / PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_POLL_MS));
  const ended = s.activity.list().find((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_EXIT_GRACE_MS');
  assert.equal(ended.action, 'close');
  assert.match(ended.summary, /ended the 3 test Studios \(pids 501, 502, 503\)/);
  assert.ok(s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS' && /multi-client test of Duel gave no report/.test(e.summary)));
  assert.ok(s.calls.some((c) => c.tool === 'multiClean'), 'the gateway\'s scripts come out of the copy');
  assert.deepEqual(s.closed, ['agent:copy1']);
});

test('harness: modules in folders under Suites and Units go in as Rojo syncs them (a kit in Suites/Kit/), and only the top-level ones are suites', () => {
  const repo = makeRepo(tmp());
  const suites = path.join(repo.server, 'Suites');
  fs.mkdirSync(path.join(suites, 'Kit', 'Deep'), { recursive: true });
  fs.writeFileSync(path.join(suites, 'Kit', 'Handshake.lua'), 'return "handshake"');
  fs.writeFileSync(path.join(suites, 'Kit', 'Deep', 'Wire.luau'), 'return "wire"');
  fs.writeFileSync(path.join(suites, 'Kit', 'notes.md'), 'not a module');
  fs.mkdirSync(path.join(suites, 'Gear'));
  fs.writeFileSync(path.join(suites, 'Gear', 'init.lua'), 'return function(t) end');
  fs.writeFileSync(path.join(suites, 'Gear', 'Part.lua'), 'return "part"');
  fs.mkdirSync(path.join(repo.server, 'Units', 'Helpers'));
  fs.writeFileSync(path.join(repo.server, 'Units', 'Helpers', 'Math.lua'), 'return "math"');
  // Deeper than PLAYTESTS_SCRIPTED_LAYOUT_MODULE_DEPTH: left out.
  const deep = path.join(suites, 'Kit', 'A', 'B', 'C', 'D');
  fs.mkdirSync(deep, { recursive: true });
  fs.writeFileSync(path.join(deep, 'TooDeep.lua'), 'return 1');
  const tests = discoverTests(path.dirname(repo.projectPath));
  assert.deepEqual(tests.serverSuites.map((s) => s.name), ['Gear', 'Round'], 'a folder with an init module is a suite; a plain folder is not');
  assert.deepEqual(suiteNames(tests), ['Gear', 'Hud', 'Round']);
  assert.deepEqual(tests.units.map((u) => u.name), ['Alpha', 'Beta']);
  assert.deepEqual(tests.inner.map((m) => `${m.side} ${m.folder}/${[...m.path, m.name].join('/')} ${m.source === null ? 'Folder' : 'Module'}`), [
    'Server Units/Helpers Folder', 'Server Units/Helpers/Math Module',
    'Server Suites/Gear/Part Module',
    'Server Suites/Kit Folder', 'Server Suites/Kit/A Folder', 'Server Suites/Kit/A/B Folder', 'Server Suites/Kit/A/B/C Folder',
    'Server Suites/Kit/Deep Folder', 'Server Suites/Kit/Deep/Wire Module', 'Server Suites/Kit/Handshake Module',
  ]);
  const code = injectLuau(tests);
  assert.match(code, /\{"Server","Suites","Kit",nil,\{\}\}/);
  assert.match(code, /\{"Server","Suites","Handshake",\[=*\[\nreturn "handshake"\]=*\],\{"Kit"\}\}/);
  assert.match(code, /\{"Server","Suites","Wire",\[=*\[\nreturn "wire"\]=*\],\{"Kit","Deep"\}\}/);
  assert.ok(code.indexOf('"Kit",nil') < code.indexOf('"Handshake"'), 'a folder before what it holds');
  assert.doesNotMatch(code, /TooDeep/);
  assert.match(code, /for _, name in entry\[5\] or \{\} do/);
});

test('harness: Luau is filled from the constants with nothing left open, and no source or value ends the long string it is in', () => {
  const tests = discoverTests(path.dirname(duelProject(tmp()).repo.projectPath));
  assert.deepEqual([suiteClients(tests, 'Duel'), suiteClients(tests, 'Round')], [2, 1], 'the clients line of either half');
  const multi = { id: 'mc_1', names: ['Duel'], clients: 2, bootSeconds: 120, suiteSeconds: 600 };
  const settings = ['ReplicatedStorage', 'Settings'];
  const keys = [{ key: 'Place', path: ['Place'], value: 7 }, { key: 'Note', path: ['Note'], value: 'ends ]]' }];
  const inject = injectLuau(tests);
  const overrides = overridesLuau(settings, keys);
  const read = readSettingsLuau([{ path: settings, keys: [{ Key: 'A', Path: ['A'], Value: 1 }] }]);
  const check = checkSourcesLuau({ play: false, list: '[]]=]', harness: { Server: 'a', Client: 'b' }, stamp: 'run_1:x', placeScripts: '{"Listed":false,"Scripts":{}}' });
  for (const code of [
    inject, overrides, read, check, overridesLuau(settings, keys, { set: { key: 'Place', path: ['Place'] }, name: { key: 'Name', path: ['Name'] } }),
    unitLuau('ru_1', 'Al'), unitLuau('ru_1', null), unitPollLuau('ru_1'), readyLuau(), requestLuau('rp_1', ['A']), requestLuau('rp_1', null), pollLuau('rp_1'), logLuau(12.5),
    multiStartLuau(multi), multiStartLuau({ ...multi, wire: true }), multiPollLuau('mc_1'), multiCleanLuau(),
    wireSampleLuau('mc_1'), wireReadLuau('mc_1'), wireStateLuau({ set: 'go' }), wireStateLuau({ want: 'done' }),
  ]) {
    assert.doesNotMatch(code, /__[A-Z][A-Z_]+__/, code.slice(0, 80));
    assert.doesNotMatch(code, /--@include/, code.slice(0, 80));
  }
  assert.match(inject, /return "runner \]\]"\]=\]/);
  assert.match(overrides, /\[=\[\n[^\n]*"Value":"ends \]\]"[^\n]*\]=\]/);
  assert.match(check, /\[==\[\n\[\]\]=\]\]==\]/);
  // Studio could not parse it with the keys filled into its opening comment too (a long string ends the comment's line).
  assert.ok(read.slice(0, read.indexOf('local HttpService')).split('\n').every((line) => line === '' || line.startsWith('--')));
  assert.equal(read.split('"Key":"A"').length, 2);
});

// ------------------------------------------------------------ what counts as a pass (the result contract, 2026-12-28)

/** A run whose suites answer with cases[name] (default: one pass); units with unitReport. */
const answering = (root, cases, { unitReport, repo } = {}) => {
  const { projects } = oneProject(root, repo);
  /** @type {*} */
  const s = setup({
    projects,
    studio: (kind, target) => {
      if (kind === 'units' && unitReport) return JSON.stringify(unitReport);
      if (kind !== 'poll') return undefined;
      const { id, names: [name] } = s.sent.get(target);
      const list = (cases[name] ?? [{ Case: 'works', Status: 'pass', Checks: 1 }]).map((c) => ({ Suite: name, Seconds: 1, ...c }));
      return JSON.stringify({ Id: id, Ok: true, Result: { Ok: true, Seconds: 1, Cases: list } });
    },
  });
  return s;
};

test('a known red is never a pass, in the old shape (pass with KnownRed) or the new; skips and known reds are counted beside the passes', () => {
  const cases = [
    { Suite: 'A', Case: 'ok', Status: 'pass', Seconds: 1 },
    { Suite: 'A', Case: 'old', Status: 'pass', Seconds: 1, KnownRed: 'issue 12', Message: 'known red, still red (issue 12): expected 1, got 2' },
    { Suite: 'A', Case: 'new', Status: 'known red', Seconds: 1, KnownRed: 'issue 13', Message: 'issue 13: expected 1, got 3' },
    { Suite: 'A', Case: 'later', Status: 'skip', Seconds: 0, Message: 'needs a second player' },
    { Suite: 'A', Case: 'slow', Status: 'timeout', Seconds: 15, Message: 'still running after 15s' },
    { Suite: 'A', Case: 'lays the map out', Status: 'pass', Seconds: 1, Checks: 0 },
  ];
  assert.deepEqual(cases.map(caseKind), ['pass', 'known red', 'known red', 'skipped', 'fail', 'setup']);
  const sum = summarize([{ Seconds: 1, PassedOmitted: 4, Cases: cases }]);
  assert.deepEqual([sum.passed, sum.failed, sum.skipped, sum.known_red], [5, 1, 1, 2]);
  assert.deepEqual(sum.failures?.map((f) => f.line), ['TIMEOUT A > slow (15s): still running after 15s']);
  assert.deepEqual(sum.set_aside, [
    { line: 'KNOWN RED A > old (1s): known red, still red (issue 12): expected 1, got 2' }, { line: 'KNOWN RED A > new (1s): issue 13: expected 1, got 3' },
    { line: 'SKIP A > later (0s): needs a second player' },
  ]);
  assert.equal(caseLine(cases[5]), 'SETUP A > lays the map out (1s)');
});

test('a suite, or the unit pass, asked for with no passing case leaves the run untested though the others passed, named with why; a failure still wins', async () => {
  const cases = {
    Round: [{ Case: 'a', Status: 'skip', Message: 'needs a second player' }, { Case: 'b', Status: 'pass', KnownRed: 'issue 12', Message: 'known red, still red (issue 12): x' }],
    Shop: [], Setup: [{ Case: 'lays the map out', Status: 'pass', Checks: 0 }],
  };
  const repo = { serverSuites: ['Round', 'Shop', 'Setup'], clientSuites: ['Hud'] };
  const s = answering(tmp(), cases, { repo });
  const { result, value, shown } = await s.run({ project: 'Game', report: true });
  assert.equal(shown.verdict, 'untested');
  assert.equal(result.isError, true);
  assert.equal(value.ok, false);
  assert.equal(shown.reason, 'Round has no passing case: 1 skipped (needs a second player), 1 known red (known red, still red (issue 12): x); Setup has no passing case: only setup cases ran; Shop has no passing case: no case ran');
  assert.equal(shown.fault, 'yours');
  assert.deepEqual([shown.suites.passed, shown.suites.failed, shown.suites.skipped, shown.suites.known_red], [1, 0, 1, 1]);
  assert.deepEqual([shown.units.passed, shown.units.skipped, shown.units.known_red], [2, 0, 0]);
  // The kept run and the report say the same.
  const [kept] = s.feature.runs.list();
  assert.equal(kept.state, 'untested');
  assert.deepEqual(kept.games[0].suites, { passed: 1, failed: 0, skipped: 1, known_red: 1 });
  const md = fs.readFileSync(value.report.markdown, 'utf8');
  assert.match(md, /## UNTESTED: Game/);
  assert.match(md, /Suites: 1 passed, 0 failed, 1 skipped, 1 known red, /);
  assert.match(md, /- SKIP Round > a \(1s\): needs a second player/);
  // One failing case anywhere: failed.
  const f = answering(tmp(), { ...cases, Hud: [{ Case: 'timer', Status: 'timeout', Message: 'still running after 15s' }] }, { repo });
  assert.equal((await f.run({ project: 'Game' })).shown.verdict, 'failed');

  // The unit pass: every case known red, none matching the filter, or no unit modules.
  const red = answering(tmp(), {}, { unitReport: { Ok: true, Seconds: 1, Cases: [{ Suite: 'Alpha', Case: 'adds', Status: 'pass', KnownRed: 'issue 9', Message: 'known red, still red (issue 9): x' }] } });
  assert.equal((await red.run({ project: 'Game' })).shown.reason, 'the unit pass has no passing case: 1 known red (known red, still red (issue 9): x)');
  const none = answering(tmp(), {}, { unitReport: { Ok: true, Seconds: 0, Modules: 0, Cases: [] } });
  const n = (await none.run({ project: 'Game', suites: [], filter: 'Nope' })).shown;
  assert.deepEqual([n.verdict, n.reason], ['untested', "the unit pass has no passing case: no unit module's name contains 'Nope'"]);
  const empty = answering(tmp(), {}, { repo: { units: [] } });
  const e = (await empty.run({ project: 'Game', suites: ['Round'], unit: true })).shown;
  assert.deepEqual([e.verdict, e.reason], ['untested', 'the unit pass has no passing case: PlayTest/Units has no modules']);
  // Not asked for: a game with no units passes on its suites.
  assert.equal((await answering(tmp(), {}, { repo: { units: [] } }).run({ project: 'Game' })).shown.verdict, 'passed');
});

// ------------------------------------------------------------ long unit reports (PLAYTESTS_SCRIPTED_UNIT_REPORT_MAX_CHARS)

test('run_playtest: a unit answer cut short names its failing case and says why, not just "(units) > (run)" (JB Engine, 2026-12-07)', async () => {
  const { projects } = oneProject(tmp());
  const pass = (n) => ({ Seconds: 0, Side: 'Edit', Status: 'pass', Suite: 'ActionMachine', Case: `phase ${n}` });
  const cases = [...Array.from({ length: 40 }, (_, i) => pass(i)), { Seconds: 0, Side: 'Edit', Status: 'fail', Suite: 'OwnerSwap', Case: 'hands the NPC back', Message: 'OwnerSwap:41: expected 1, got 2' }, ...Array.from({ length: 40 }, (_, i) => pass(i + 40))]; // not-a-rule: passing cases around one failure
  const whole = JSON.stringify({ Modules: 77, Seconds: 5.4, Version: 1, Ok: false, Cases: cases });
  const cut = whole.slice(0, Math.floor(whole.length * 0.8)); // not-a-rule: execute_luau cut the answer
  const s = setup({ projects, studio: (kind) => (kind === 'units' ? cut : undefined) });
  await s.run({ project: 'Game', suites: [] }, {});
  const [run] = s.feature.runs.list();
  assert.equal(run.state, 'failed');
  const failures = run.games[0].failures;
  assert.equal(failures[0], 'FAIL OwnerSwap > hands the NPC back (0s): OwnerSwap:41: expected 1, got 2', 'the failing unit is named');
  assert.equal(failures[1], `FAIL (units) > (run) (?s): the unit report could not be read: its ${cut.length}-character answer was cut short (execute_luau cuts long answers) or is not JSON; the cases that did not pass, as far as it got, are listed`);
  assert.equal(failures.length, 2);
});

// ------------------------------------------------------------ long suite reports (PLAYTESTS_SCRIPTED_REPORT_PART_BYTES)

const ANSWER_LIMIT = 100_000; // not-a-rule: about where execute_luau cuts an answer
/** What Studio answers a poll for this report: as report-part.luau does it (whole when the poll asks for no part), cut at execute_luau's limit. */
function studioAnswer(report, code) {
  const from = Number(/local from = (\d+)/.exec(code)?.[1] ?? 0);
  const most = Number(/#raw <= (\d+) then return raw/.exec(code)?.[1] ?? 0);
  const bytes = Buffer.from(report);
  if (!from || (from === 1 && bytes.length <= most)) return report.slice(0, ANSWER_LIMIT);
  let to = Math.min(from + most - 1, bytes.length);
  while (to < bytes.length && (bytes[to] & 0xC0) === 0x80) to--; // not-a-rule: a UTF-8 continuation byte
  return `PART ${to < bytes.length ? to + 1 : 0} ${bytes.length}\n${bytes.subarray(from - 1, to).toString('utf8')}`.slice(0, ANSWER_LIMIT);
}
/** A suite's cases whose metrics make the report longer than two answers, with characters of several bytes in them. */
const longCases = (suite, extra = {}) => Array.from({ length: 50 }, (_, i) => ({ Suite: suite, Case: `case ${i}`, Status: 'pass', Seconds: 0.1, Side: 'Server', Metrics: { trace: 'é→x'.repeat(1000 + i) }, ...extra })); // not-a-rule: a long report

test('run_playtest: a suite whose report is longer than one answer is read in parts, every case of it, and passes', async () => {
  const { projects } = oneProject(tmp(), { clientSuites: [] });
  const s = setup({ projects });
  const long = setup({ projects, studio: (kind, target, code) => (kind === 'poll' ? studioAnswer(JSON.stringify({ Id: long.sent.get(target).id, Ok: true, Result: { Ok: true, Seconds: 5, Cases: longCases('Round') } }), code) : undefined) });
  const { value } = await long.run({ project: 'Game', suites: ['Round'] });
  assert.equal(value.ok, true, JSON.stringify(value.suites?.failures ?? value).slice(0, 400));
  assert.equal(value.suites.passed, 50);
  assert.ok(long.calls.filter((c) => c.tool === 'poll').length > 2, 'one poll per part');
  await s.run({ project: 'Game', suites: ['Round'] });
  assert.equal(s.calls.filter((c) => c.tool === 'poll').length, 1, 'a report that fits is one poll, as before');
});

test('run_playtest: a suite report that still comes cut or loses a part is not run and the run untested, never failed', async () => {
  const { projects } = oneProject(tmp(), { clientSuites: [] });
  const whole = (id) => JSON.stringify({ Id: id, Ok: true, Result: { Ok: true, Cases: longCases('Round') } });
  for (const [what, answer] of [
    ['cut', (id) => whole(id).slice(0, ANSWER_LIMIT)],
    ['a part gone', (id, code) => (/local from = 1\n/.test(code) ? studioAnswer(whole(id), code) : 'PENDING')],
    ['a part cut', (id, code) => studioAnswer(whole(id), code).slice(0, 20_000)],
  ]) {
    const s = setup({ projects, studio: (kind, target, code) => (kind === 'poll' ? answer(s.sent.get(target).id, code) : undefined) });
    const { value, shown } = await s.run({ project: 'Game', suites: ['Round'] });
    assert.equal(value.state, 'untested', `${what}: ${JSON.stringify(shown).slice(0, 400)}`);
    assert.match(JSON.stringify(shown), /the report could not be read \(/, what);
  }
});

test('run_playtest cancel: only the session that started a run may cancel it; a queued run leaves the line at once and never opens a copy (PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY, run_8b24923c 2026-12-07)', async () => {
  const { projects } = oneProject(tmp());
  const gates = [];
  let free = false;
  const s = setup({ projects, turn: async () => { if (!free) await new Promise((r) => gates.push(r)); return text({ ok: true, status: 'granted', ticket: 'pt_1' }); } });
  const going = [0, 1, 2].map((i) => s.run({ project: 'Game', copies: 1 }, { intent: `run ${i}`, session: `s${i}` }));
  await until(() => gates.length === 3);
  const call = async (args, callCtx) => { const r = await s.feature.tools[0].handler(args, callCtx); return { isError: r.isError, value: JSON.parse(textOf(r)) }; };
  const queued = (await call({ project: 'Game' }, { intent: 'accidental all-suites run', session: 'owner' })).value;
  assert.equal(queued.state, 'queued');
  assert.equal(s.feature.summary().inLine, 1);

  // Another agent, or a call with no session, may not.
  for (const ctx of [{ session: 'someone-else' }, {}]) {
    const refused = await call({ project: 'Game', cancel: queued.run }, ctx);
    assert.equal(refused.isError, true);
    assert.equal(refused.value.error, `Only the session that started ${queued.run} may cancel it.`);
  }
  assert.equal(s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY' && e.action === 'refuse').length, 2, 'each refusal is a Decision');
  assert.equal(s.feature.summary().inLine, 1, 'still in line');

  const done = await call({ project: 'Game', cancel: queued.run }, { session: 'owner' });
  assert.equal(done.isError, false);
  assert.equal(done.value.cancelled, 'queued');
  assert.equal(s.feature.summary().inLine, 0, 'it left the line at once');
  const decision = s.activity.list().find((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY' && e.action === 'other');
  assert.equal(decision.summary, `run_playtest Game (${queued.run}) cancelled by the session that started it: it left the line before it had a copy`);
  await until(() => s.feature.runs.list().find((r) => r.id === queued.run)?.state !== 'running');
  const answer = await call({ project: 'Game', result_of: queued.run }, { session: 'owner' });
  assert.deepEqual([answer.isError, answer.value.state, answer.value.cancelled, answer.value.error], [true, 'untested', true, 'Cancelled by the session that started it (run_playtest cancel).']);
  const again = await call({ project: 'Game', cancel: queued.run }, { session: 'owner' });
  assert.equal(again.value.error, `${queued.run} already ended (untested).`);

  free = true;
  for (const g of gates.splice(0)) g();
  for (const r of await Promise.all(going)) assert.equal(r.value.ok, true, 'the other runs are untouched');
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy').length, 3, 'the cancelled run never opened a copy');
  assert.equal(s.feature.summary().running, 0);
});

test('run_playtest cancel: a running run has Play stopped and its copy closed once, starts no further Play session, and answers cancelled', async () => {
  const { projects } = oneProject(tmp(), { serverSuites: ['Round', 'Shop', 'Bank'], clientSuites: [] });
  let polls = 0;
  // The suites never answer: only the cancel ends the run (each poll yields to timers, as a real call does).
  const s = setup({ projects, studio: (kind) => (kind === 'poll' ? new Promise((r) => { polls += 1; setTimeout(() => r('PENDING'), 2); }) : undefined) });
  const call = async (args, callCtx) => { const r = await s.feature.tools[0].handler(args, callCtx); return { isError: r.isError, value: JSON.parse(textOf(r)) }; };
  const started = (await call({ project: 'Game', copies: 1 }, { intent: 'all suites by mistake', session: 'owner' })).value;
  await until(() => polls > 0);
  const out = await call({ project: 'Game', cancel: started.run }, { session: 'owner' });
  assert.deepEqual([out.isError, out.value.cancelled, out.value.closing], [false, 'running', ['agent:copy1']]);

  await until(() => s.feature.runs.list()[0].state !== 'running');
  const answer = await call({ project: 'Game', result_of: started.run }, { session: 'owner' });
  assert.equal(answer.value.cancelled, true);
  assert.equal(answer.value.state, 'untested');
  assert.match(answer.value.error, /Cancelled by the session that started it/);
  await until(() => s.closed.includes('agent:copy1'));
  await new Promise((r) => setTimeout(r, 20)); // not-a-rule: anything still closing has its chance
  assert.equal(s.calls.filter((c) => c.tool === 'close_studio').length, 1, 'closed once, by the cancel');
  assert.ok(s.calls.some((c) => c.tool === 'start_stop_play' && c.args.is_start === false), 'Play stopped');
  assert.equal(s.calls.filter((c) => c.tool === 'start_stop_play' && c.args.is_start === true).length, 1, 'no further Play session started');
  assert.ok(!s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS'), 'not reported as a suite timeout');
  const decision = s.activity.list().find((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_CANCEL_OWNER_ONLY' && e.action === 'close');
  assert.match(decision.summary, /cancelled by the session that started it: Play stops and agent:copy1 closes$/);
  assert.equal(s.feature.summary().running, 0, 'its slot is free');
});

test('the user closes a run\'s copy from the dashboard (takeCopy): its share ends there with what answered, no fresh copy opens, the run never closes it again, and its slot waits for the close (PLAYTESTS_SCRIPTED_COPY_TAKEN_TEXT, the user 2027-01-01)', async () => {
  const { projects } = oneProject(tmp(), { serverSuites: ['Bank', 'Round', 'Shop'], clientSuites: [] });
  let polls = 0;
  let gone = false;
  // The first suite answers; the second never does, and once the copy is closed nothing there answers.
  const s = setup({ projects, studio: (kind) => {
    if (gone) return text('No Roblox Studio instances are connected.', true);
    if (kind !== 'poll') return undefined;
    polls += 1;
    return polls === 1 ? undefined : new Promise((r) => { setTimeout(() => r(gone ? text('No Roblox Studio instances are connected.', true) : 'PENDING'), 2); });
  } });
  const call = async (args, callCtx) => { const r = await s.feature.tools[0].handler(args, callCtx); return { isError: r.isError, value: JSON.parse(textOf(r)) }; };
  const started = (await call({ project: 'Game', copies: 1 }, { intent: 'all suites', session: 'owner' })).value;
  await until(() => polls > 2);
  /** @type {() => void} */
  let finish = () => {};
  const closing = s.feature.takeCopy('agent:copy1', () => { gone = true; return new Promise((r) => { finish = () => r('closed'); }); });
  await until(() => s.feature.runs.list().find((r) => r.id === started.run)?.state !== 'running');
  assert.equal(s.feature.summary().running, 1, 'its slot is held until the close is done');
  finish();
  assert.equal(await closing, 'closed', 'takeCopy answers what the work did');
  await s.feature.idle();
  assert.equal(s.feature.summary().running, 0);
  assert.equal(s.calls.filter((c) => c.tool === 'open_test_copy').length, 1, 'no fresh copy');
  assert.equal(s.calls.filter((c) => c.tool === 'close_studio').length, 0, "the close is the user's");
  const whole = s.feature.runs.answer(started.run);
  assert.equal(whole.suites.passed, 1, 'the suite that answered keeps its result');
  assert.equal(whole.suites.not_run.length, 2);
  assert.match(whole.error, /^The user ended this playtest from the dashboard, while playing suite/);
  assert.equal(whole.fault, 'user');
  // A window no run uses: only the work.
  assert.equal(await s.feature.takeCopy('agent:other', async () => 7), 7);
});

// ------------------------------------------------------------ several playtest machines
// Alex 2026-12-07: "im gonna use the home pc for playtests too i got another windows laptop coming. make sure theres no
// bugs with assigning playtests across multiple machines". Each machine with Playtests here on has its own scripted
// slots (testCopies.maxPerMachine); a copy, and all of a multi-client copy's slots, stay on one machine.
const perMachine = (slots) => ({ machines: Object.fromEntries(Object.entries(slots).map(([m, n]) => [m, { 'testCopies.maxPerMachine': n }])) });
/** Solo copies that play until their target's gate opens (release(target), or release() for all). */
function gated() {
  const gates = new Map();
  const gate = (target) => { if (!gates.has(target)) { let open; const p = new Promise((r) => { open = r; }); gates.set(target, { p, open }); } return gates.get(target); };
  let all = false;
  return {
    studio: (kind, target) => (kind === 'poll' && !all ? gate(target).p.then(() => undefined) : undefined),
    release: (target) => { if (target) gate(target).open(); else { all = true; for (const g of gates.values()) g.open(); } },
  };
}
const opens = (s) => s.calls.filter((c) => c.tool === 'open_test_copy');
const startRun = (s, args, intent) => s.feature.tools[0].handler({ project: 'Game', unit: false, ...args }, { intent }).then((r) => JSON.parse(textOf(r)));
const answerOf = (s, run) => s.feature.tools[0].handler({ project: 'Game', result_of: run.run }, {}).then((r) => JSON.parse(textOf(r)));

test('several machines: each copy goes to the machine with the most scripted slots free, none past its own testCopies.maxPerMachine, and the line holds the rest', async () => {
  const { projects } = oneProject(tmp());
  const g = gated();
  const s = setup({ projects, machines: () => ['agent', 'home', 'edu'], values: perMachine({ home: 2, edu: 2 }), studio: g.studio });
  const runs = [];
  for (let i = 0; i < 8; i++) runs.push(await startRun(s, { suites: ['Round'] }, `run ${i}`));
  await until(() => opens(s).length === 7 && s.calls.filter((c) => c.tool === 'poll').length === 7);
  // The Mac's 3 (the default) and each PC's 2: a tie goes to the machine listed first.
  assert.deepEqual(opens(s).map((c) => c.args.machine), ['agent', 'agent', 'home', 'edu', 'agent', 'home', 'edu']);
  assert.deepEqual(s.feature.summary().machines, [{ machine: 'agent', running: 3, slots: 3 }, { machine: 'home', running: 2, slots: 2 }, { machine: 'edu', running: 2, slots: 2 }]);
  assert.equal(s.feature.summary().maxCopies, 7);
  const hold = s.activity.list().find((e) => e.rule === 'testCopies.maxPerMachine' && e.action === 'hold');
  assert.equal(hold.summary, `run_playtest Game (${runs[7].run}) waits in line for a copy slot: agent 3 of 3 in use (3 open), home 2 of 2 in use (2 open), edu 2 of 2 in use (2 open), and 0 runs wait ahead`);
  // home's first copy finishes: the run waiting takes that slot, on home.
  g.release('home:copy3');
  await until(() => opens(s).length === 8);
  assert.equal(opens(s)[7].args.machine, 'home');
  g.release();
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  for (const run of runs) assert.equal((await answerOf(s, run)).ok, true);
  assert.equal(s.feature.summary().running, 0);
  assert.ok(s.feature.summary().machines.every((m) => m.running === 0));
});

test('several machines: a multi-client copy takes all its slots on one machine, waits while no single machine has them free, and never splits', async () => {
  const { projects } = duelProject(tmp());
  const g = gated();
  /** @type {*} */
  let s;
  const atStart = [];
  s = setup({
    projects, machines: () => ['agent', 'home'],
    studio: (kind, target) => { if (kind === 'multiStart') atStart.push([target, s.feature.summary().machines, s.feature.holds()]); return g.studio(kind, target); },
  });
  const a = await startRun(s, { suites: ['Round'] }, 'solo on agent');
  const b = await startRun(s, { suites: ['Round'] }, 'solo on home');
  await until(() => s.calls.filter((c) => c.tool === 'poll').length === 2);
  assert.deepEqual(opens(s).map((c) => c.args.machine), ['agent', 'home']);
  // 4 slots are free across the two, but neither has 3: the two-player run waits.
  const duel = await startRun(s, { suites: ['Duel'] }, 'duel');
  await until(() => s.activity.list().some((e) => e.rule === 'playtests.scripted.maxClients' && e.action === 'hold' && e.action === 'hold'));
  assert.match(s.activity.list().find((e) => e.rule === 'playtests.scripted.maxClients' && e.action === 'hold').summary, /waits in line for 3 copy slots on one machine .*: agent 1 of 3 in use \(1 open\), home 1 of 3 in use \(1 open\), and/);
  assert.equal(opens(s).length, 2);
  g.release('home:copy2');
  await until(() => s.calls.some((c) => c.tool === 'multiStart'));
  // home emptied first: the whole test goes there, its 3 slots on home.
  assert.equal(atStart[0][0], 'home:copy3');
  assert.deepEqual(atStart[0][1], [{ machine: 'agent', running: 1, slots: 3 }, { machine: 'home', running: 3, slots: 3 }]);
  // What holds them, as Devices lists it (holds): the solo copy on agent, and on home the duel's copy with room for its server and players.
  assert.deepEqual(atStart[0][2].map((h) => [h.machine, h.target, h.weight]).sort(), [['agent', 'agent:copy1', 1], ['home', 'home:copy3', 3]]);
  assert.ok(atStart[0][2].every((h) => h.id && h.since && h.project && h.purpose && h.run), JSON.stringify(atStart[0][2]));
  g.release();
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  for (const run of [a, b, duel]) assert.equal((await answerOf(s, run)).ok, true);
  assert.equal(s.feature.summary().running, 0);
  assert.deepEqual(s.feature.holds(), [], 'every share let its slots go as it ended');
});

test('several machines: a machine that leaves mid-run takes no one from the line; the runs waiting go to the machines left, each in a fresh copy', async () => {
  const { projects } = oneProject(tmp());
  const g = gated();
  let here = ['agent', 'home'];
  const s = setup({ projects, machines: () => here, values: perMachine({ agent: 1, home: 1 }), studio: g.studio });
  const a = await startRun(s, { suites: ['Round'] }, 'a');
  const b = await startRun(s, { suites: ['Round'] }, 'b');
  await until(() => s.calls.filter((c) => c.tool === 'poll').length === 2);
  const c = await startRun(s, { suites: ['Round'] }, 'c');
  await until(() => s.activity.list().some((e) => e.rule === 'testCopies.maxPerMachine' && e.action === 'hold'));
  here = ['agent'];
  g.release('home:copy2');
  await until(() => s.closed.includes('home:copy2'));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(opens(s).length, 2, "the run waiting did not go to home's freed slot");
  // agent's copy closes; the run waiting gets a fresh copy there (no copy is ever handed on).
  g.release('agent:copy1');
  await until(() => opens(s).length === 3);
  g.release('agent:copy3');
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  await s.feature.idle();
  for (const run of [a, b, c]) assert.equal((await answerOf(s, run)).ok, true);
  assert.equal((await answerOf(s, c)).copies[0].target_studio_id, 'agent:copy3');
  assert.equal(opens(s).length, 3);
  assert.deepEqual(s.closed.sort(), ['agent:copy1', 'agent:copy3', 'home:copy2']);
  await s.feature.stop();
});

test('several machines: while no machine can take a copy the line waits; a machine that joins takes it; past PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS each run is told why', async () => {
  const { projects } = oneProject(tmp());
  let t = Date.parse('2026-12-07T12:00:00Z');
  let here = [];
  const s = setup({
    projects, now: () => t, machines: () => here, allowed: () => ['home'],
    open: (args) => (args.machine ? undefined : { ok: false, error: "No machine that allows playtests can take a test copy right now: 'home' is not connected." }),
  });
  const run = await startRun(s, { suites: ['Round'] }, 'waits for home');
  await until(() => s.activity.list().some((e) => e.action === 'hold'));
  assert.match(s.activity.list().find((e) => e.action === 'hold').summary, /waits in line for a copy slot: no machine in Playtests or Both mode can take a copy now, and 0 runs wait ahead/);
  assert.equal(opens(s).length, 0);
  // home connects: the line looks again (its recheck, or machinesChanged) and the run opens its copy there.
  here = ['home'];
  s.feature.machinesChanged();
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  assert.equal((await answerOf(s, run)).ok, true);
  assert.equal(opens(s)[0].args.machine, 'home');

  // Gone again, for longer than the wait: the run goes on to open its copy, which says why.
  here = [];
  const late = await startRun(s, { suites: ['Round'] }, 'home stays down');
  await until(() => s.activity.list().filter((e) => e.action === 'hold').length === 2);
  t += PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS;
  s.feature.machinesChanged();
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
  const answer = await answerOf(s, late);
  assert.equal(answer.ok, false);
  assert.match(JSON.stringify(answer), /'home' is not connected/);
  assert.equal(opens(s)[1].args.machine, undefined, 'open() picked, and refused');
  assert.ok(s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_NO_MACHINE_WAIT_MS'));
  assert.equal(s.feature.summary().running, 0);
});

// 2026-12-07: two Jungle Base NpcHeadSpin runs (run_92acd447, run_2237809e) failed at 50 s of suites on one
// "Target is not reachable" from the play server, though the gateway's own hint said the Server was back: retry it.
const UNREACHABLE = 'Network action ExecuteLuau.runCode sent to DMN_ID_PLAYSERVER failed - Target is not reachable (ExecuteLuau.runCode, DMN_ID_PLAYSERVER). No OnInvoke handler responded for this action. Sender: DMN_ID_STANDALONE.\nStudio has settled in Play mode and the Server datamodel is available now (datamodels: Client, Server). Retry the call.';

test('a play server that stays unreachable leaves the suites not run after PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES tries, with its message; an error of the game\'s own fails at once', async () => {
  const { projects } = oneProject(tmp());
  let polls = 0;
  const s = setup({ projects, studio: (kind) => (kind === 'poll' ? (polls++, text(UNREACHABLE, true)) : undefined) });
  const { value } = await s.run({ project: 'Game', unit: false });
  assert.equal(value.ok, false);
  assert.equal(polls, 2 * (PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES + 1), 'each of the 2 suites, tried that often');
  assert.deepEqual(value.suites.not_run.map((f) => f.line.replace(/ \(\?s\).*/, '')), ['NOT RUN Hud > (run)', 'NOT RUN Round > (run)']);
  assert.match(value.suites.not_run[0].line, /Target is not reachable/);
  assert.equal(value.suites.failed, 0);
  assert.equal(value.verdict, 'untested');
  assert.match(value.reason, /^Hud, Round gave no result: .*Target is not reachable/, 'one reason, naming both suites');

  let other = 0;
  const t = setup({ projects, studio: (kind) => (kind === 'poll' ? (other++, text('Server.PlayTest:12: attempt to index nil', true)) : undefined) });
  const r = (await t.run({ project: 'Game', unit: false })).value;
  assert.equal(r.verdict, 'failed');
  assert.equal(other, 2, 'not a transient error: no retry (one poll for each of the 2 suites)');
  assert.ok(!t.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES'));
});

// 2026-12-07: Jungle Base's full runs failed 5-8 s into the units on edu (4 of 4) and home (1 of 3) with "Target is
// not reachable" from the Edit datamodel: one long call that ran every unit lost its answer. Units now start in a
// thread of their own and polls read the report, each tried again on a transient error, never run twice.
const EDIT_UNREACHABLE = 'Network action ExecuteLuau.runCode sent to DMN_ID_EDIT failed - Target is not reachable (ExecuteLuau.runCode, DMN_ID_EDIT). No OnInvoke handler responded for this action. Sender: DMN_ID_STANDALONE.';
const unitTries = (s) => s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES').map((e) => e.summary.replace(/^.*?: /, ''));
const quoted = EDIT_UNREACHABLE.split('\n')[0].slice(0, PLAYTESTS_SCRIPTED_QUOTE_CHARS);

test('units: a start whose answer was lost is not sent again when the poll finds it running (never run twice)', async () => {
  const { projects } = oneProject(tmp());
  let starts = 0;
  let polls = 0;
  const report = JSON.stringify({ Ok: true, Seconds: 9, Cases: [{ Suite: 'Npc', Case: 'spins', Status: 'pass', Seconds: 9, Side: 'Edit' }] });
  const s = setup({
    projects,
    studio: (kind) => {
      if (kind === 'units') { starts++; return text(EDIT_UNREACHABLE, true); } // it ran; only its answer was lost
      if (kind === 'unitsPoll') return ++polls === 1 ? 'UNITS_PENDING' : report;
      return undefined;
    },
  });
  const { value } = await s.run({ project: 'Game', suites: [] });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(starts, 1, 'the units started once');
  assert.equal(polls, 2);
  assert.deepEqual(unitTries(s), [`the Edit datamodel did not answer the unit start (${quoted}); checking whether they started in ${PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS / 1000} s (1 of at most ${PLAYTESTS_SCRIPTED_POLL_TRANSIENT_RETRIES})`]);
  assert.equal(s.sleeps.filter((ms) => ms === PLAYTESTS_SCRIPTED_POLL_TRANSIENT_WAIT_MS).length, 1);
});

/** The router's answer when a machine's link closed under a call. */
const linkClosed = (target) => text(`${target} on '${target.split(':')[0]}': could not run 'execute_luau': MCP error -32000: Connection closed`, true);

test('units: a copy that is lost while they run sends them to another machine; lost there too, the run is untested, never failed', async () => {
  const { projects } = oneProject(tmp());
  // The link closes under the first copy's poll; the second copy answers.
  const s = setup({ projects, machines: () => ['de', 'agent'], studio: (kind, target) => (kind === 'unitsPoll' && target.endsWith('copy1') ? linkClosed(target) : undefined) });
  const { value } = await s.run({ project: 'Game' });
  assert.equal(value.verdict, 'passed', JSON.stringify(value));
  assert.deepEqual([value.units.passed, value.suites.passed], [2, 2]);
  assert.equal(opens(s).length, 2);
  assert.match(value.notes.join(), /the unit tests, Hud, Round ran again on/);

  const t = setup({ projects, machines: () => ['de', 'agent'], studio: (kind, target) => (kind === 'unitsPoll' ? linkClosed(target) : undefined) });
  const { value: gone, result } = await t.run({ project: 'Game', report: true });
  assert.match(fs.readFileSync(gone.report.markdown, 'utf8'), /\*\*1 of 1 game\(s\) untested\.\*\*[\s\S]*## UNTESTED: Game/);
  assert.deepEqual([gone.verdict, gone.fault, gone.requeued, result.isError], ['untested', 'gateway', 1, true]);
  assert.equal(opens(t).length, 1 + PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES);
  assert.match(gone.reason, /^the unit tests gave no report: .*Connection closed/);
  assert.equal(gone.units, undefined);
  assert.deepEqual([gone.suites.failed, gone.suites.not_run.length], [0, 2], 'the suites that never got their turn are named');
  assert.equal(t.feature.runs.list()[0].state, 'untested');
});

// 2027-01-02, run_4cbd9be3: a unit held a Studio for over 40 s; its answer came 1.5 s after the poll was given up.
test('units: a Studio one unit holds for longer than a usual poll keeps its copy, and the units pass there', async () => {
  const { projects } = oneProject(tmp());
  let clock = 1_000_000;
  const held = PLAYTESTS_SCRIPTED_POLL_TIMEOUT_MS + 15_000;
  const report = JSON.stringify({ Ok: true, Seconds: 55, Cases: [{ Suite: 'Npc', Case: 'spins', Status: 'pass', Seconds: 55, Side: 'Edit' }] });
  /** @type {*} */
  let s;
  s = setup({
    projects, now: () => clock, machines: () => ['de', 'agent'],
    studio: (kind, target) => {
      if (kind !== 'unitsPoll') return undefined;
      const limit = s.calls.filter((c) => c.tool === 'unitsPoll').at(-1).timeoutMs;
      clock += Math.min(held, limit);
      return limit < held ? timedOut(target) : report;
    },
  });
  const { value } = await s.run({ project: 'Game', suites: [] });
  assert.equal(value.verdict, 'passed', JSON.stringify(value));
  assert.equal(value.units.passed, 1);
  assert.equal(opens(s).length, 1, 'no second copy was needed');
});

test('a multi-client test whose copy stops answering goes to another machine; one Studio cannot read is untested', async () => {
  const { projects } = duelProject(tmp());
  const s = setup({ projects, machines: () => ['de', 'agent'], studio: (kind, target) => (kind === 'multiPoll' && target.endsWith('copy1') ? linkClosed(target) : undefined) });
  s.rules.useValues({ 'testCopies.maxPerMachine': 4 });
  const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.verdict, 'passed', JSON.stringify(value));
  assert.equal(opens(s).length, 2);

  const t = setup({ projects, studio: (kind) => (kind === 'multiPoll' ? text(EDIT_UNREACHABLE, true) : undefined) });
  const unread = (await t.run({ project: 'Game', suites: ['Duel'], unit: false })).value;
  assert.equal(unread.verdict, 'untested');
  assert.match(unread.reason, /Target is not reachable/);
  assert.match(multiStartLuau({ id: 'x', names: ['Duel'], clients: 2, bootSeconds: 1, suiteSeconds: 1, wire: false }), /Status = "not run", Fault = "roblox"/, 'a test Studio ended with no report answered nothing');
});

test('units: polls that stay UNITS_PENDING stop at PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS', async () => {
  const { projects } = oneProject(tmp());
  let clock = 1_000_000;
  const s = setup({ projects, now: () => clock, studio: (kind) => { if (kind === 'unitsPoll') { clock += PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS / 4; return 'UNITS_PENDING'; } return undefined; } });
  const { value } = await s.run({ project: 'Game', suites: [] });
  assert.equal(value.ok, false);
  assert.ok(s.calls.filter((c) => c.tool === 'unitsPoll').length <= 4);
  assert.match(value.units.failures[0].line, new RegExp(`the unit tests gave no report within ${PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS / 1000} s; Studio still answered and they were still running, so a unit test may never end`));
  assert.equal(value.verdict, 'failed', 'Studio answered: what does not end is the game\'s');
});

test('PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES: Playtests here turned off between the turn and the copy sends it to another machine; a machine that keeps failing ends the run after two tries; a test that fails is never sent again', async () => {
  const { projects } = oneProject(tmp());
  let homeOn = true;
  const off = setup({
    projects,
    machines: () => (homeOn ? ['home', 'agent'] : ['agent']),
    open: async (args) => { if (args.machine === 'home') { homeOn = false; return { ok: false, error: "Playtests are not allowed on 'home'. They go to 'agent'." }; } return undefined; },
  });
  const moved = (await off.run({ project: 'Game', suites: ['Round'] })).value;
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.deepEqual(opens(off).map((c) => c.args.machine), ['home', 'agent']);

  // Still listed, still failing: two more tries, then the error is reported.
  const stuck = setup({
    projects,
    machines: () => ['home'],
    studio: (kind) => (kind === 'inject' ? { content: [{ type: 'text', text: "Tool 'execute_luau' is not provided by machine 'home' (home)." }], isError: true } : undefined),
  });
  const failed = (await stuck.run({ project: 'Game', suites: ['Round'] })).value;
  assert.equal(failed.ok, false);
  assert.match(failed.error, /is not provided by machine 'home'/);
  assert.equal(opens(stuck).length, 1 + 2);
  assert.equal(stuck.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES').length, 2);
  assert.equal(stuck.feature.summary().running, 0);

  // DEVICES_UNANSWERED_SKIPS_PLAYTESTS (DE, 2026-12-12: run_4502bc14, run_9d1a55c1): a paired machine that did not answer
  // a host call while its copy was made sends the run to another machine, not reported untested.
  for (const error of [
    "Could not check the Studios open on 'home': 'home' did not answer host.listStudioProcesses within 30 s (rule: Test copies at once)",
    "Could not deliver the copy to 'home': 'home' did not answer host.writePlaceChunk within 30 s",
    "Could not check 'home' for 'game-20261225-212122.v3.rbxl': Unable to reach Roblox Studio right now. Nothing was launched.",
  ]) {
    let homeUp = true;
    const flaky = setup({ projects, machines: () => (homeUp ? ['home', 'agent'] : ['agent']), open: async (args) => { if (args.machine === 'home') { homeUp = false; return { ok: false, error }; } return undefined; } });
    const went = (await flaky.run({ project: 'Game', suites: ['Round'] })).value;
    assert.equal(went.ok, true, JSON.stringify(went));
    assert.deepEqual(opens(flaky).map((c) => c.args.machine), ['home', 'agent'], error);
  }

  // Any other failure, or one after the tests were written in, is the run's answer at once.
  const broken = setup({ projects, machines: () => ['home', 'agent'], studio: (kind) => (kind === 'inject' ? { content: [{ type: 'text', text: 'Edit datamodel crashed' }], isError: true } : undefined) });
  const once = (await broken.run({ project: 'Game', suites: ['Round'] })).value;
  assert.equal(once.ok, false);
  assert.equal(opens(broken).length, 1);
  assert.equal(broken.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES').length, 0);
});

/** Studio MCP's answer when a Studio drops mid-call (backend.js), as an error result. */
const droppedMidCall = (target, tool) => text(fill(HEALTH_END_CALLS_ON_STUDIO_DISCONNECT_TEXT, { target, machine: target.split(':')[0], tool, seconds: 3 }), true);

test("PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES: a copy whose Studio crashes as Play starts (the MacBook's 'quit unexpectedly', 2026-12-07 run_4f93f313) goes back to its place in line for a fresh copy on any machine, not reported as a failure", async () => {
  const { projects } = oneProject(tmp());
  const s = setup({
    projects,
    machines: () => ['agent'],
    startPlay: (target) => (target === 'agent:copy1' ? droppedMidCall(target, 'start_stop_play') : undefined),
  });
  const { value } = await s.run({ project: 'Game', suites: ['Round'] });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(value.error, undefined);
  // The same machine again: the crash is Studio's, not the machine's.
  assert.deepEqual(opens(s).map((c) => c.args.machine), ['agent', 'agent']);
  assert.equal(value.copies.length, 1);
  assert.equal(value.copies[0].target_studio_id, 'agent:copy2');
  assert.ok(s.closed.includes('agent:copy1'), 'the crashed copy is closed');
  // No stop sent to the Studio that went away.
  assert.equal(s.calls.filter((c) => c.tool === 'start_stop_play' && !c.args.is_start && c.args.target_studio_id === 'agent:copy1').length, 0);
  const back = s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES');
  assert.equal(back.length, 1);
  assert.equal(back[0].machine, 'agent');
  assert.equal(back[0].studio, 'agent:copy1');
  assert.match(back[0].summary, new RegExp(`the copy's Studio on 'agent' went away as Play started, before any suite ran \\(Play did not start: Studio agent:copy1 disconnected .*back to its place in line for a fresh copy \\(1 of at most ${PLAYTESTS_SCRIPTED_PLAY_CRASH_REQUEUES}\\)`));
  assert.equal(s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES').length, 0);
  assert.equal(s.feature.summary().running, 0);
  assert.ok(s.feature.summary().machines.every((m) => m.running === 0), 'every slot is given back');
});

/** The router's answer when a call to a copy got no answer in time (its machine went down mid-run), as an error result. */
const timedOut = (target) => text(fill(AGENT_TEXT_REFUSALS_CALL_TIMED_OUT, { tool: 'execute_luau', target, seconds: 40, marked: HEALTH_MARKED_UNRESPONSIVE_TEXT }), true);

test("PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES: a copy whose machine stops answering mid-run (a machine's crash, run_5374b721, 2026-12-09) keeps what answered; the suites left run again on another machine, with a note, not as failures", async () => {
  const { projects } = oneProject(tmp());
  /** @type {*} */
  let s;
  let lostOn = null;
  s = setup({
    projects,
    machines: () => ['de', 'agent'],
    // The first copy answers Round, then its machine goes down while Hud runs.
    studio: (kind, target) => {
      if (kind !== 'poll') return undefined;
      lostOn ??= target;
      return target === lostOn && s.sent.get(target)?.names?.includes('Hud') ? timedOut(target) : undefined;
    },
  });
  const { value } = await s.run({ project: 'Game', suites: ['Round', 'Hud'], unit: true, copies: 1, clip: true });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(value.error, undefined);
  assert.equal(value.clip, 'C:/clips/a.mp4', 'the clip asked for is of the copy that took over');
  assert.deepEqual([value.suites.passed, value.suites.failed], [2, 0], 'Round from the lost copy, Hud from the new one');
  assert.equal(value.units.passed, 2, 'the units that ran in the lost copy keep their results');
  const [first, second] = opens(s);
  assert.equal(opens(s).length, 2);
  const from = lostOn.split(':')[0];
  const to = second.args.machine ?? 'agent';
  assert.notEqual(to, from, 'never back to the machine that lost it while another can take playtests');
  // Only what was left runs again: no units, only Hud.
  const again = second.args.machine ? `${second.args.machine}:copy2` : 'agent:copy2';
  assert.equal(s.calls.filter((c) => c.tool === 'units' && c.target === again).length, 0);
  assert.deepEqual(s.calls.filter((c) => c.tool === 'request' && c.target === again).map((c) => JSON.parse(/\[(=*)\[\n([\s\S]*?)\]\1\]/.exec(c.args.code)[2])), [['Hud']]);
  // No Play stop sent to a copy that stopped answering.
  assert.equal(s.calls.filter((c) => c.tool === 'start_stop_play' && !c.args.is_start && c.args.target_studio_id === lostOn).length, 0);
  assert.ok(first);
  const note = (value.notes ?? []).find((n) => /ran again on/.test(n));
  assert.ok(note, JSON.stringify(value.notes));
  assert.ok(note.startsWith(fill(PLAYTESTS_SCRIPTED_COPY_LOST_TEXT, { suites: 'Hud', to, from, why: 'X' }).split(' (X)')[0]), note);
  assert.match(note, /got no answer from/);
  const back = s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES');
  assert.equal(back.length, 1);
  assert.equal(back[0].machine, from);
  assert.match(back[0].summary, new RegExp(`the copy on '${from}' stopped answering mid-run .*Hud go back to their place in line for another machine \\(1 of at most ${PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES}\\)`));
  assert.equal(s.feature.summary().running, 0);
  assert.ok(s.feature.summary().machines.every((m) => m.running === 0), 'every slot is given back');
});

test('PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES: lost again on the second machine, the suites left are not run (said why) and the run is untested, or failed when a case had failed; a suite that fails in a copy that still answers is never run again', async () => {
  const { projects } = oneProject(tmp());
  /** @type {*} */
  let s;
  s = setup({
    projects,
    machines: () => ['de', 'agent'],
    studio: (kind, target) => (kind === 'poll' && s.sent.get(target)?.names?.includes('Hud') ? timedOut(target) : undefined),
  });
  const { value } = await s.run({ project: 'Game', suites: ['Round', 'Hud'], unit: false, copies: 1 });
  assert.equal(value.ok, false);
  assert.equal(opens(s).length, 1 + PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES);
  assert.equal(s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES').length, PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES);
  assert.deepEqual([value.suites.passed, value.suites.failed], [1, 0], 'Round kept from the first copy; Hud never answered, so it did not fail');
  assert.deepEqual([value.verdict, value.fault], ['untested', 'roblox']);
  const prefix = fill(PLAYTESTS_SCRIPTED_COPY_LOST_NOT_RUN_TEXT, { machine: 'M', why: 'W' }).split("'M'")[0];
  assert.ok(value.suites.not_run.some((c) => c.line.startsWith('NOT RUN Hud > (not run)') && c.line.includes(prefix)), JSON.stringify(value.suites));
  assert.ok(!(value.notes ?? []).some((n) => /ran again on/.test(n)), 'no "ran again" note when it did not');
  assert.equal(s.feature.summary().running, 0);

  // A case that failed before its copy was lost: the run failed, whatever Hud would have said.
  const red = (id) => JSON.stringify({ Id: id, Ok: true, Result: { Ok: false, Seconds: 1, Cases: [{ Suite: 'Round', Case: 'works', Status: 'fail', Message: 'expected 1, got 2', Side: 'Server' }] } });
  /** @type {*} */
  const both = setup({
    projects,
    machines: () => ['de', 'agent'],
    studio: (kind, target) => {
      if (kind !== 'poll') return undefined;
      const { id, names } = both.sent.get(target);
      return names.includes('Hud') ? timedOut(target) : red(id);
    },
  });
  const beside = await both.run({ project: 'Game', suites: ['Round', 'Hud'], unit: false, copies: 1 });
  assert.deepEqual([beside.value.verdict, beside.result.isError, beside.value.fault], ['failed', false, undefined]);
  assert.deepEqual([beside.value.suites.failed, beside.value.suites.not_run.length], [1, 1]);

  // A suite that fails in a copy that still answers is the test's answer: one copy, no requeue.
  const failing = setup({
    projects,
    machines: () => ['de', 'agent'],
    studio: (kind) => (kind === 'poll' ? text(red('x')) : undefined),
  });
  const failed = (await failing.run({ project: 'Game', suites: ['Round'], unit: false })).value;
  assert.equal(failed.ok, false);
  assert.equal(opens(failing).length, 1);
  assert.equal(failing.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES').length, 0);
});

// ------------------------------------------------------------ overrides (PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY)
// 2026-12-07: Jungle Base's "dry flips" (one unfinished switch on for a full pass) staged on disk tainted other runs.

test('overrides: checked before any copy opens (keys, values, overrides_module, one game)', () => {
  assert.equal(parseOverrides(undefined, undefined), null);
  assert.deepEqual(parseOverrides({ 'Body.Machine': true, Speed: 12, 'Npc.Parts': ['A', 'B'], Look: { Hair: 'swap' } }, 'src/Shared/Settings'), {
    overrides: [
      { key: 'Body.Machine', path: ['Body', 'Machine'], value: true },
      { key: 'Speed', path: ['Speed'], value: 12 },
      { key: 'Npc.Parts', path: ['Npc', 'Parts'], value: ['A', 'B'] },
      { key: 'Look', path: ['Look'], value: { Hair: 'swap' } },
    ],
  });
  assert.match(parseOverrides({ 'Body.Machine': true }, undefined).error, /needs overrides_module/);
  assert.match(parseOverrides(undefined, 'src/Shared/Settings').error, /without overrides/);
  assert.match(parseOverrides({}, 'M').error, /empty/);
  assert.match(parseOverrides([true], 'M').error, /must be an object/);
  assert.match(parseOverrides({ 'Body..Machine': true }, 'M').error, /not a dotted path/);
  assert.match(parseOverrides({ 'Body.Machine': null }, 'M').error, /no null/);
  assert.match(parseOverrides({ Parts: ['A', null] }, 'M').error, /no null/);
  // No cap on how many keys one run sets (the user, 2026-12-08).
  const many = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`K${i}`, i]));
  assert.equal(/** @type {*} */ (parseOverrides(many, 'M')).overrides.length, 500);
});

test('overrides: set in the copy before the harness, echoed (key, old, new) in the answer, the run record and a Decision', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({ projects });
  assert.equal((await s.run({ project: 'Game', suites: [] })).value.ok, true);
  const { value } = await s.run({ project: 'Game', overrides: { 'Body.Machine': true, Speed: 12 }, overrides_module: 'ReplicatedStorage.Common.Shared.Settings' });
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.deepEqual(value.overrides, [{ key: 'Body.Machine', old: false, new: true }, { key: 'Speed', old: false, new: 12 }]);
  assert.equal(value.copies[0].target_studio_id, 'agent:copy2', 'a fresh copy');
  assert.ok(s.closed.includes('agent:copy2'), 'closed after the run');
  const mine = s.calls.filter((c) => c.target === 'agent:copy2').map((c) => c.tool);
  assert.deepEqual(mine.slice(0, 3), ['overrides', 'inject', 'units'], 'before the harness and Units');
  assert.equal(s.calls.find((c) => c.tool === 'overrides').datamodel, 'Edit');
  assert.match(s.calls.find((c) => c.tool === 'overrides').args.code, /local path = \{"ReplicatedStorage", "Common", "Shared", "Settings"\}/);
  const d = s.activity.list().find((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY');
  assert.match(d.summary, /ReplicatedStorage\.Common\.Shared\.Settings set in agent:copy2 for this run only: Body\.Machine false -> true, Speed false -> 12$/);
  const record = s.feature.runs.list()[0];
  assert.deepEqual(record.overrides, value.overrides);
  // Left out in the next run: the same module, and the answer names it (54 refused runs in two days, 2027-01-01).
  const next = (await s.run({ project: 'Game', overrides: { Speed: 9 } })).value;
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.equal(next.overrides_module, 'ReplicatedStorage.Common.Shared.Settings');
});

test('overrides: a key that does not resolve fails the run before Units and Play; a bad request answers before any copy opens', async () => {
  const { projects } = oneProject(tmp());
  const s = setup({ projects, studio: (kind) => (kind === 'overrides' ? 'OVERRIDES_ERROR Body.Machin does not resolve: Body has no Machin' : undefined) });
  const { value } = await s.run({ project: 'Game', overrides: { 'Body.Machin': true }, overrides_module: 'ReplicatedStorage.Settings' });
  assert.equal(value.ok, false);
  assert.match(value.error, /the overrides could not be set in ReplicatedStorage\.Settings: Body\.Machin does not resolve: Body has no Machin/);
  for (const tool of ['inject', 'units', 'start_stop_play']) assert.ok(!s.calls.some((c) => c.tool === tool), tool);
  assert.deepEqual(s.closed, ['agent:copy1']);

  const t = setup({ projects });
  for (const [args, why] of [
    [{ project: 'Game', overrides: { 'Body.Machine': true } }, /needs overrides_module/],
    [{ project: 'all', overrides: { 'Body.Machine': true }, overrides_module: 'ReplicatedStorage.Settings' }, /not 'all'/],
    [{ project: 'Game', overrides: { 'Body.Machine': true }, overrides_module: 'src/Common/Settings' }, /no Rojo tree/],
  ]) {
    const r = await t.run(args);
    assert.equal(r.value.ok, false);
    assert.match(r.value.error, why);
  }
  assert.ok(!t.calls.some((c) => c.tool === 'open_test_copy'));
});

test('2026-12-10 wedge: a copy waiting for room on a full machine frees the launch turn (copies behind it open on other machines), and once copies that would not close take that machine, it stops waiting and goes elsewhere', async () => {
  const { projects } = oneProject(tmp());
  let stuck = 0; // test-copy Studios on edu that would not close, as the test copies count them (openCount others)
  const waitedOnEdu = [];
  const open = async (args, _n, callCtx) => {
    if (args.machine !== 'edu') return undefined;
    // The test copies' claim on a full edu: waits for room (no end: waitMs Infinity) until giveUp says why.
    const room = callCtx.room;
    room.onWait({ position: 1, machine: 'edu', open: 2, limit: 2 });
    waitedOnEdu.push(room.waitMs);
    stuck = 2;
    for (;;) {
      const why = room.giveUp();
      if (why) return { ok: false, error: why, ended: true };
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const s = setup({ projects, open, machines: () => ['edu', 'agent'], values: perMachine({ edu: 2, agent: 2 }), others: (m) => (m === 'edu' ? stuck : 0) });
  const first = await startRun(s, { suites: ['Round'] }, 'first');
  await until(() => waitedOnEdu.length === 1);
  const second = await startRun(s, { suites: ['Round'] }, 'second');
  const a = await s.feature.tools[0].handler({ project: 'Game', result_of: second.run, wait_seconds: 30 }, {}).then((r) => JSON.parse(textOf(r)));
  assert.equal(a.ok, true, 'the second run opened and ran on agent while the first waited for room on edu');
  assert.equal(opens(s).find((c) => c.callCtx.intent === 'second').args.machine, 'agent');
  const b = await s.feature.tools[0].handler({ project: 'Game', result_of: first.run, wait_seconds: 30 }, {}).then((r) => JSON.parse(textOf(r)));
  assert.equal(b.ok, true, b.error);
  assert.deepEqual(opens(s).filter((c) => c.callCtx.intent === 'first').map((c) => c.args.machine), ['edu', 'agent'], 'it left edu for agent');
  assert.equal(waitedOnEdu[0], Infinity);
  const gone = s.activity.list().find((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_ROOM_GONE_TEXT');
  assert.match(gone.summary, /stopped waiting for room on 'edu': 'edu' has no room left for this copy: 0 of its test copies at once are left for run_playtest/);
  assert.ok(s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MACHINE_FAULT_REQUEUES' && e.machine === 'edu'), 'back in line for another machine');
  // Each copy gives its slot back once it has closed, just after its run answers.
  await until(() => s.feature.summary().running === 0);
  assert.deepEqual(s.feature.summary().machines.map((m) => [m.machine, m.running, m.slots]), [['edu', 0, 0], ['agent', 0, 2]]);
});

test('a machine whose memory fits one copy is given one, whatever its number says: the next run goes elsewhere (2027-01-01)', async () => {
  const { projects } = oneProject(tmp());
  const went = [];
  const open = async (args) => { went.push(args.machine); await until(() => went.length === 2); return undefined; };
  const s = setup({ projects, open, machines: () => ['edu', 'agent'], values: perMachine({ edu: 4, agent: 1 }), fits: (m) => (m === 'edu' ? 1 : null) });
  const runs = [await startRun(s, { suites: ['Round'] }, 'first'), await startRun(s, { suites: ['Round'] }, 'second')];
  for (const r of runs) {
    const a = await s.feature.tools[0].handler({ project: 'Game', result_of: r.run, wait_seconds: 30 }, {}).then((x) => JSON.parse(textOf(x)));
    assert.equal(a.ok, true, a.error);
  }
  assert.deepEqual(went, ['edu', 'agent']);
});

test('2026-12-10 regression: with every machine\'s slots taken by Studios run_playtest does not hold, runs wait in line (never fail); a copy waiting for room moves only once another machine has room', async () => {
  const { projects } = oneProject(tmp());
  let here = ['edu']; // the Mac signed out: only edu, whose 2 slots copies that would not close take
  let stuck = 2;
  const waits = [];
  const open = async (args, _n, callCtx) => {
    if (args.machine !== 'edu') return undefined;
    const room = callCtx.room;
    room.onWait({ position: 1, machine: 'edu', open: 2, limit: 2 });
    waits.push('edu');
    for (;;) {
      const why = room.giveUp();
      if (why) return { ok: false, error: why, ended: true };
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const s = setup({ projects, open, machines: () => here, values: perMachine({ edu: 2, mac: 2 }), others: (m) => (m === 'edu' ? stuck : 0) });
  const queued = await startRun(s, { suites: ['Round'] }, 'no room anywhere');
  await until(() => s.activity.list().some((e) => e.action === 'hold'));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(opens(s).length, 0, 'nobody is let in with no slot to hold');
  assert.equal(s.feature.runs.list().find((r) => r.id === queued.run).state, 'running', 'it waits in line');
  // The Mac signs back in: the line looks again and the run opens there.
  here = ['edu', 'mac'];
  s.feature.machinesChanged();
  await until(() => s.feature.runs.list().find((r) => r.id === queued.run).state !== 'running');
  assert.equal((await answerOf(s, queued)).ok, true);
  assert.deepEqual(opens(s).map((c) => c.args.machine), ['mac']);

  // A copy let onto edu while it had room, whose room copies that would not close then take, with no room elsewhere
  // (the Mac gone again): it keeps waiting on edu; once the Mac is back it goes there.
  stuck = 0;
  here = ['edu'];
  s.feature.machinesChanged();
  const moving = await startRun(s, { suites: ['Round'] }, 'edu then mac');
  await until(() => waits.length === 1);
  stuck = 2;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(s.feature.runs.list().find((r) => r.id === moving.run).state, 'running', 'still waiting on edu, not failed');
  assert.ok(!s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_ROOM_GONE_TEXT'));
  here = ['edu', 'mac'];
  s.feature.machinesChanged();
  await until(() => s.feature.runs.list().find((r) => r.id === moving.run).state !== 'running');
  assert.equal((await answerOf(s, moving)).ok, true);
  // It left edu (the first run's copy, kept warm on the Mac, may take it there).
  assert.match(s.activity.list().find((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_ROOM_GONE_TEXT').summary, /stopped waiting for room on 'edu'/);
  assert.equal(waits.length, 1, 'it never went back to edu');
  await until(() => s.feature.summary().running === 0);
});

/** A game whose tests are bigger than one part of the write (DEVICES_LINK_CHUNK_BYTES, 4 MB): three 1.5 MB suites. */
function bigProject(root) {
  const made = oneProject(root, { serverSuites: ['Round', 'Kit', 'Gear'] });
  for (const s of ['Round', 'Kit', 'Gear']) fs.writeFileSync(path.join(made.repo.server, 'Suites', `${s}.lua`), `-- ${'pad '.repeat(400_000)}\nreturn "${s}"`);
  return made;
}

test('a game whose tests are bigger than one device-link message is written in parts, then plays (Jungle Base 8.1 MB, 2026-12-11)', async () => {
  const { projects } = bigProject(tmp());
  const s = setup({ projects });
  const { value } = await s.run({ project: 'Game', unit: false });
  assert.equal(value.ok, true, JSON.stringify(value));
  const parts = s.calls.filter((c) => c.tool === 'inject');
  assert.equal(parts.length, 2);
  for (const p of parts) assert.ok(Buffer.byteLength(JSON.stringify(p.args.code)) <= 4 * 1024 * 1024, 'each part at most the link\'s piece size');
  assert.deepEqual(parts.map((p) => p.datamodel), ['Edit', 'Edit']);
  assert.equal(value.suites.passed, 4);
});

// ------------------------------------------------------------ 10x plan batch 1: the pipeline
// B2: the hub save runs while a run waits in line, holding no slot. E1/E5: the answer comes at results; Play stops and
// the copy closes after it, and the slot is given back only once the close is confirmed. F1: a units report stays in
// its box until the gateway acks it, so a lost poll answer never runs the units again.

test('hub save while in line: a run whose save has not settled keeps its place while a ready run behind it takes the slot; one save per game per run, handed to open()', async () => {
  const { projects } = oneProject(tmp());
  let saveA;
  const saves = [new Promise((r) => { saveA = r; }), Promise.resolve({ status: 'saved', seconds: 1, windows: [] })];
  const g = gated();
  const s = setup({ projects, machines: () => ['agent'], values: perMachine({ agent: 1 }), studio: g.studio, saveFirst: () => saves.shift() });
  const a = await startRun(s, { suites: ['Round'] }, 'A');
  const b = await startRun(s, { suites: ['Round'] }, 'B');
  await until(() => opens(s).length === 1);
  assert.equal(opens(s)[0].callCtx.intent, 'B', 'B, ready, went first');
  assert.equal((await answerOf(s, { run: a.run })).state, 'queued', 'A keeps its place');
  assert.deepEqual(await opens(s)[0].callCtx.saved, { status: 'saved', seconds: 1, windows: [] }, "open() gets the run's save and saves nothing again");
  saveA({ status: 'failed', seconds: 2, windows: [], error: 'Studio busy' });
  g.release();
  await until(() => opens(s).length === 2);
  assert.equal(opens(s)[1].callCtx.intent, 'A');
  await until(() => s.feature.runs.list().every((r) => r.state !== 'running' && r.state !== 'queued'));
  assert.equal(s.calls.filter((c) => c.tool === 'saveFirst').length, 2, 'one save per run');
  const answerA = await answerOf(s, { run: a.run });
  assert.equal(answerA.ok, true, 'a failed hub save still runs the copy');
  assert.deepEqual(answerA.copies[0].hub_save, { status: 'failed', seconds: 2 });
  assert.equal((await answerOf(s, { run: b.run })).ok, true);
});

test('answer at results: Play stops and the copy closes after the answer; a slow close holds the slot until it is confirmed (E1, E5)', async () => {
  const { projects } = oneProject(tmp());
  let closeNow;
  const closeGate = new Promise((r) => { closeNow = r; });
  const pipeline = [];
  const s = setup({ projects, pipeline, close: () => closeGate.then(() => ({ ok: true, closed: true })) });
  const value = JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', async: false }, { intent: 'slow close' })));
  assert.equal(value.ok, true);
  assert.equal(s.feature.summary().running, 1, 'the slot is held while the copy closes');
  await until(() => s.calls.some((c) => c.tool === 'close_studio'));
  assert.equal(s.calls.filter((c) => c.tool === 'start_stop_play').length, 2, 'Play stopped after the answer');
  assert.ok(s.feature.detached().length > 0, 'an update waits for the wrap-up');
  closeNow();
  await s.feature.idle();
  assert.equal(s.feature.summary().running, 0, 'given back once the close is confirmed');
  const slot = pipeline.find(([k]) => k === 'slot')?.[1];
  assert.equal(slot.holder, 'run');
  assert.equal(slot.closed, true);
  assert.equal(slot.target, 'agent:copy1');
  for (const k of ['queue_seconds', 'opening_seconds', 'running_seconds', 'stop_seconds', 'closing_seconds', 'held_seconds']) assert.equal(typeof slot[k], 'number', k);
});

test('a failed close strands the copy: its slot is held until a retry closes it, never given back unconfirmed while it may still run (E5)', async () => {
  const { projects } = oneProject(tmp());
  let tries = 0;
  const pipeline = [];
  let freeAt = null;
  const s = setup({ projects, pipeline, close: () => (++tries === 1 ? { ok: false, error: 'the link dropped' } : undefined) });
  const { value } = await s.run({ project: 'Game', suites: ['Round'], unit: false });
  assert.equal(value.ok, true);
  await until(() => pipeline.some(([k]) => k === 'slot'));
  freeAt = tries;
  assert.equal(freeAt, 2, 'the slot came back only after the retry closed it');
  assert.equal(s.feature.summary().running, 0);
  assert.equal(pipeline.find(([k]) => k === 'slot')[1].closed, false, 'the first close was not confirmed');
  assert.ok(s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_STRANDED_RETRY_MS' && e.action === 'close'));
  assert.deepEqual(s.closed, ['agent:copy1']);
});

// 2026-12-12 and 2026-12-13 on a MacBook: Studio started a multi-client test's two players a second apart as its sign-in
// token ran out; the second, holding the old token, was refused and logged the account out.
test('PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN: a multi-client test that would start as the sign-in token runs out waits until it has, with a Decision', async () => {
  const { projects } = duelProject(tmp());
  const t = Date.parse('2026-12-13T14:07:50Z');
  const renewed = t - (PLAYTESTS_SCRIPTED_TOKEN_RENEW_EARLIEST_MS - 10_000);
  const s = setup({ projects, now: () => t, hostFor: () => ({ host: { tokenRenewedAt: async () => new Date(renewed).toISOString() } }) });
  const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.ok, true, JSON.stringify(value));
  const turn = s.activity.list().filter((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN');
  assert.deepEqual(turn.map((e) => [e.action, e.machine]), [['hold', 'agent']]);
  const wait = renewed + PLAYTESTS_SCRIPTED_TOKEN_RENEW_LATEST_MS - t;
  assert.ok(s.sleeps.includes(wait), `slept ${wait} ms: ${JSON.stringify(s.sleeps)}`);
});

test('STUDIO_LAUNCH_GAP_COUNTS_TEST_STARTS: a multi-client test starts its server and players inside the launcher\'s window for its machine, counted as a launch there', async () => {
  const { projects } = duelProject(tmp());
  /** @type {{machine: string, label: string, o: *, starts: number[]}[]} */
  const windows = [];
  const s = setup({
    projects,
    quietWindow: async (machine, task, label, o) => {
      const w = { machine, label, o, starts: [s.calls.filter((c) => c.tool === 'multiStart').length] };
      windows.push(w);
      const out = await task();
      w.starts.push(s.calls.filter((c) => c.tool === 'multiStart').length);
      return out;
    },
  });
  const { value } = await s.run({ project: 'Game', suites: ['Duel'], unit: false });
  assert.equal(value.ok, true, JSON.stringify(value));
  const spaced = windows.filter((w) => w.o?.starts === true);
  assert.equal(spaced.length, 1, JSON.stringify(windows));
  assert.equal(spaced[0].machine, 'agent');
  assert.match(spaced[0].label, /Game/);
  assert.deepEqual(spaced[0].starts, [0, 1], 'the test was started inside it');
});

test("a project on another machine whose app can't hand its code over stays untested, and the hub's folder of the same path is never tested for it", async () => {
  const { project } = oneProject(tmp());
  const away = { ...project, id: 'p9', name: 'Hollow Game', host: 'igloo' };
  const list = { p9: away, p1: project };
  const projects = { find: (q) => { const p = Object.values(list).find((x) => x.id === q || x.name === q); return p ? { project: p } : { error: 'no' }; }, list: () => Object.keys(list).map((id) => ({ id })) };
  const s = setup({ projects });
  for (const extra of [{}, { overrides: { 'Body.Machine': true }, overrides_module: 'src/Settings.lua' }]) {
    const r = await s.run({ project: 'Hollow Game', ...extra });
    assert.equal(r.value.verdict, 'untested');
    assert.match(r.value.error, /no link to other PCs/);
  }
  await assert.rejects(s.feature.injectHarness('p9', 'agent:x'), /no link to other PCs/);
  assert.equal(s.calls.length, 0, 'no copy opened, nothing written into one');

  // 'all': listed first, it does not hide the hub's project of the same path, and the answer and report name it.
  const { value } = await s.run({ project: 'all', report: true });
  assert.equal(value.verdict, 'passed', JSON.stringify(value));
  assert.equal(value.hosted_elsewhere.length, 1);
  assert.match(value.hosted_elsewhere[0], /^Hollow Game was not tested/);
  const md = fs.readFileSync(value.report.markdown, 'utf8');
  assert.match(md, /## PASS: Game/);
  assert.match(md, /- Hollow Game was not tested: its files are on 'igloo'/);

  delete list.p1;
  const none = await s.run({ project: 'all' });
  assert.equal(none.value.verdict, 'refused');
  assert.match(none.value.error, /Hollow Game was not tested/);
});

test("Places agents can't playtest: run_playtest of a listed place is refused at once, and 'all' leaves it out", async () => {
  const rootA = tmp(); const rootB = tmp();
  const a = makeRepo(rootA); const b = makeRepo(rootB);
  const list = {
    map: { id: 'map', name: 'Big Map', projectPath: a.projectPath, placeIds: [10] },
    game: { id: 'game', name: 'Alpha', projectPath: path.join(rootA, path.basename(a.projectPath)), placeIds: [20] }, // same repo
    other: { id: 'other', name: 'Beta', projectPath: b.projectPath, placeIds: [30] },
  };
  const projects = { find: (q) => (list[q] ? { project: list[q] } : { error: 'no' }), list: () => Object.keys(list).map((id) => ({ id })) };
  const values = (...ids) => ({ global: { 'playtests.placesAgentsCantPlaytest': ids } });
  const s = setup({ projects, values: values('10') });
  for (const args of [{}, { report: true }, { async: true }, { unit: true }]) {
    const { value, result } = await s.run({ project: 'map', ...args });
    assert.deepEqual([value.verdict, value.fault, result.isError], ['refused', 'yours', true]);
    assert.match(value.error, /^Place 10 is on the Places agents can't playtest list in Settings: .* put it in a test copy of another place of the game\./);
  }
  assert.equal(s.feature.runs.list().length, 0, 'no run started');
  const { value } = await s.run({ project: 'all', report: true });
  assert.deepEqual(value.passing.map((p) => p.project).sort(), ['Alpha', 'Beta'], 'the same repo is tested in its other place');
  assert.match(fs.readFileSync(value.report.markdown, 'utf8'), /- Big Map: Place 10 is on the Places agents can't playtest list/);
  assert.equal(value.verdict, 'passed', 'a place left out fails nothing');
  assert.equal(value.left_out.length, 1);
  assert.match(value.left_out[0], /^Big Map: Place 10 is on the Places agents can't playtest list/);
  assert.equal(value.hosted_elsewhere, undefined);
  for (const args of [{ clients: 2 }, { copies: 3 }]) assert.equal((await s.run({ project: 'map', ...args })).value.verdict, 'refused');
  const all = setup({ projects, values: values('10', '20', '30') });
  assert.equal((await all.run({ project: 'all' })).value.verdict, 'refused');

  // Listed while its copy waits: left out like the others, and the rest still counts.
  const barred = "Place 10 is on the Places agents can't playtest list in Settings";
  const late = (off) => {
    const w = setup({ projects, values: values(), open: async (args, { target }) => {
      if (!off.includes(args.project)) return null;
      w.rules.useValues(values(...off.map((id) => String(list[id].placeIds[0]))));
      return { ok: false, error: barred, fault: 'yours' };
    } });
    return w;
  };
  delete list.game;
  const some = (await late(['map']).run({ project: 'all', report: true })).value;
  assert.deepEqual([some.verdict, some.projects ?? some.passing.map((p) => p.project)].flat().map((p) => p.project ?? p), ['passed', 'Beta'], JSON.stringify(some));
  assert.match(some.left_out[0], /^Big Map: .*Place 10 is on the Places agents can't playtest list/);
  assert.match(fs.readFileSync(some.report.markdown, 'utf8'), /- Big Map: .*Place 10 is on/);
  const nothing = (await late(['map', 'other']).run({ project: 'all' })).value;
  assert.deepEqual([nothing.verdict, nothing.fault, nothing.left_out.length], ['untested', 'yours', 2], JSON.stringify(nothing));
});

// ------------------------------------------------------------ the answer: its verdict, and failures first

const failures = (n) => Array.from({ length: n }, (_, i) => ({ line: `FAIL Round > case ${i} (1s): expected ${i}` }));
const game = (o = {}) => ({ project: { id: 'p1', name: 'Game' }, ok: true, units: { passed: 3, failed: 0, seconds: 1 }, suites: { passed: 2, failed: 0, seconds: 4 }, ...o });

test('verdicts: failing cases are failed (not an error); an error with no failing case is untested; nothing run is untested', () => {
  assert.deepEqual(verdictOf(game()), { verdict: 'passed', fault: 'none' });
  assert.equal(verdictOf(game({ ok: false, suites: { passed: 1, failed: 1, failures: failures(1) } })).verdict, 'failed');
  // A failing case and a copy that broke: the tests still answered.
  assert.equal(verdictOf(game({ ok: false, error: 'copy lost', suites: { passed: 0, failed: 1, failures: failures(1) } })).verdict, 'failed');
  const lost = verdictOf({ project: { name: 'Game' }, ok: false, error: "execute_luau got no answer from edu:1 within 40 s" });
  assert.deepEqual(lost, { verdict: 'untested', reason: 'execute_luau got no answer from edu:1 within 40 s', fault: 'roblox' });
  assert.equal(verdictOf({ ok: false, error: 'something new broke' }).fault, 'gateway', 'an unknown reason is the gateway\'s to explain');
  assert.deepEqual(verdictOf({ ok: true, untested: 'no PlayTest/Units or PlayTest/Suites modules' }), { verdict: 'untested', reason: 'no PlayTest/Units or PlayTest/Suites modules', fault: 'yours' });
  assert.equal(verdictOf({ ok: true, manual_note: '1 manual suite skipped' }).verdict, 'untested');
  assert.deepEqual(verdictOf({ ok: false, cancelled: true, error: 'Cancelled' }), { verdict: 'untested', reason: 'Cancelled', fault: 'yours' });
  assert.equal(verdictIsError('failed'), false);
  assert.equal(verdictIsError('passed'), false);
  assert.equal(verdictIsError('untested'), true);
  assert.equal(verdictIsError('refused'), true);
});

test('verdicts: cases that were not run are untested, with the fault the run gave; beside a real failure the run is failed', () => {
  const notRun = [{ line: 'NOT RUN Hud > (not run) (?s): not run' }];
  const lost = game({ ok: false, error: "the copy on 'edu' stopped answering: is not connected", fault: 'gateway', suites: { passed: 1, failed: 0, not_run: notRun } });
  assert.deepEqual([verdictOf(lost).verdict, verdictOf(lost).fault], ['untested', 'gateway'], 'where the error started says whose, not its wording');
  const a = compactAnswer(lost, { run: 'run_n', budget: 3000, verbose: true });
  assert.deepEqual(a.suites, { passed: 1, failed: 0, not_run: 1 });
  assert.deepEqual(a.lines, [notRun[0].line]);
  const both = game({ ok: false, error: 'copy lost', suites: { passed: 0, failed: 1, failures: failures(1), not_run: notRun } });
  assert.equal(verdictOf(both).verdict, 'failed');
  assert.deepEqual(answerLines(both, false), [failures(1)[0].line, notRun[0].line]);
  assert.equal(verdictOf({ ok: false, failing: [{ project: { name: 'B' }, ok: false, error: 'odd', fault: 'user' }], passing: [], no_tests: [] }).fault, 'user');
});
