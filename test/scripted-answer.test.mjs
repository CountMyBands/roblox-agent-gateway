// run_playtest's answers (src/features/scripted/answer.js): the verdict, the compact answer with failures first, and
// paging the rest (10x plan D1, D3).
import test from 'node:test';
import assert from 'node:assert/strict';
import { answerLines, compactAnswer, pageAnswer, verdictIsError, verdictOf } from '../src/features/scripted/answer.js';

const failing = (n) => Array.from({ length: n }, (_, i) => ({ line: `FAIL Round > case ${i} (1s): expected ${i}` }));
const game = (o = {}) => ({ project: { id: 'p1', name: 'Game' }, ok: true, units: { passed: 3, failed: 0, seconds: 1 }, suites: { passed: 2, failed: 0, seconds: 4 }, ...o });

test('verdicts: failing cases are failed (not an error); an error with no failing case is untested; nothing run is untested', () => {
  assert.deepEqual(verdictOf(game()), { verdict: 'passed', fault: 'none' });
  assert.equal(verdictOf(game({ ok: false, suites: { passed: 1, failed: 1, failures: failing(1) } })).verdict, 'failed');
  // A failing case and a copy that broke: the tests still answered.
  assert.equal(verdictOf(game({ ok: false, error: 'copy lost', suites: { passed: 0, failed: 1, failures: failing(1) } })).verdict, 'failed');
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
  const both = game({ ok: false, error: 'copy lost', suites: { passed: 0, failed: 1, failures: failing(1), not_run: notRun } });
  assert.equal(verdictOf(both).verdict, 'failed');
  assert.deepEqual(answerLines(both, false), [failing(1)[0].line, notRun[0].line]);
  assert.equal(verdictOf({ ok: false, failing: [{ project: { name: 'B' }, ok: false, error: 'odd', fault: 'user' }], passing: [], no_tests: [] }).fault, 'user');
});

test("verdicts for 'all': any failing case is failed; only errors is untested; no project with tests is untested", () => {
  assert.equal(verdictOf({ ok: false, failing: [game({ ok: false, suites: { passed: 0, failed: 2, failures: failing(2) } })], passing: [], no_tests: [] }).verdict, 'failed');
  assert.equal(verdictOf({ ok: false, failing: [{ project: { name: 'B' }, ok: false, error: 'link is down' }], passing: [{ project: 'Game' }], no_tests: [] }).verdict, 'untested');
  assert.equal(verdictOf({ ok: true, failing: [], passing: [], no_tests: ['A'] }).verdict, 'untested');
  assert.equal(verdictOf({ ok: true, failing: [], passing: [{ project: 'Game' }], no_tests: [] }).verdict, 'passed');
});

test('lines: failures first (with their trace), console errors next, passing lines only with verbose', () => {
  const v = game({ suites: { passed: 1, failed: 1, failures: [{ line: 'FAIL Hud > timer (1s): x', trace: 'x\nstack' }], lines: ['PASS Round > ok (1s)', 'FAIL Hud > timer (1s): x'] }, errors: ['Server: boom'] });
  assert.deepEqual(answerLines(v, false), ['FAIL Hud > timer (1s): x\nx\nstack', 'ERROR Server: boom']);
  assert.deepEqual(answerLines(v, true), ['FAIL Hud > timer (1s): x\nx\nstack', 'ERROR Server: boom', 'PASS Round > ok (1s)']);
});

test('the short answer shows skipped and known-red counts beside the passes, and their lines after the console errors', () => {
  const aside = [{ line: 'KNOWN RED Hud > old (1s): issue 12' }, { line: 'SKIP Hud > later (0s): needs a second player' }];
  const v = game({ suites: { passed: 2, failed: 0, skipped: 1, known_red: 1, seconds: 4, set_aside: aside, lines: ['PASS Hud > ok (1s)', ...aside.map((a) => a.line), 'TIMEOUT Hud > slow (15s)'] }, errors: ['Server: boom'] });
  const a = compactAnswer(v, { run: 'run_s', budget: 3000, verbose: true });
  assert.equal(a.verdict, 'passed');
  assert.deepEqual(a.suites, { passed: 2, failed: 0, skipped: 1, known_red: 1, seconds: 4 });
  assert.deepEqual(a.lines, ['ERROR Server: boom', ...aside.map((x) => x.line), 'PASS Hud > ok (1s)'], 'a timeout or a known red is never among the passing lines');
});

test('a compact answer stays within its budget, names the rest and the whole answer; pages pick up where it stopped', () => {
  const v = game({ ok: false, suites: { passed: 10, failed: 200, failures: failing(200) }, copies: [{ target_studio_id: 'mac:1', timing: { open: 30 } }], code: { commit: 'abc' } });
  const budget = 3000;
  const a = compactAnswer(v, { run: 'run_x', budget, verbose: false, fullAnswer: 'C:/data/playtest-answers/run_x.json' });
  assert.ok(JSON.stringify(a).length <= budget + 200, `about the budget: ${JSON.stringify(a).length}`);
  assert.equal(a.verdict, 'failed');
  assert.equal(a.ok, false);
  assert.deepEqual(a.suites, { passed: 10, failed: 200 });
  assert.deepEqual(a.copies, [{ target_studio_id: 'mac:1' }], 'copies without their timing');
  assert.deepEqual(a.code, { commit: 'abc' });
  assert.equal(a.full_answer, 'C:/data/playtest-answers/run_x.json');
  assert.equal(a.lines[0], 'FAIL Round > case 0 (1s): expected 0');
  assert.equal(a.more.from, a.lines.length);
  assert.equal(a.more.of, 200);
  assert.equal(a.more.next, `playtest_result {run: 'run_x', from: ${a.lines.length}} gives the next lines.`);
  // Every line comes back once across the pages.
  const seen = [...a.lines];
  for (let from = a.more.from, guard = 0; from != null && guard < 200; guard++) {
    const page = pageAnswer(v, { run: 'run_x', from, budget, verbose: false });
    assert.equal(page.from, from);
    assert.ok(page.lines.length > 0);
    seen.push(...page.lines);
    from = page.more?.from;
  }
  assert.deepEqual(seen, failing(200).map((f) => f.line));
});

test('a line longer than the whole budget is cut, never left out', () => {
  const v = game({ ok: false, suites: { passed: 0, failed: 1, failures: [{ line: `FAIL A > b (1s): ${'x'.repeat(5000)}` }] } });
  const a = compactAnswer(v, { run: 'run_y', budget: 1000, verbose: false });
  assert.equal(a.lines.length, 1);
  assert.ok(a.lines[0].length < 1000);
  assert.ok(a.lines[0].startsWith('FAIL A > b'));
  assert.equal(a.more, undefined);
});

test('an untested answer says why, whose fault and whether it went back in line', () => {
  const a = compactAnswer({ project: { name: 'Game' }, ok: false, error: 'the copy on mac stopped answering', requeued: 1 }, { run: 'run_z', budget: 3000, verbose: false });
  assert.deepEqual([a.verdict, a.ok, a.reason, a.fault, a.requeued], ['untested', false, 'the copy on mac stopped answering', 'roblox', 1]);
  const b = compactAnswer({ project: { name: 'Game' }, ok: false, error: 'link is down' }, { run: 'run_w', budget: 3000, verbose: false });
  assert.equal(b.requeued, 0, 'said even when it never went back in line');
});
