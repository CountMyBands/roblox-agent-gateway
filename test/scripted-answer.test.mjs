// run_playtest's answers (src/features/scripted/answer.js): the verdict, the compact answer with failures first, and
// paging the rest (10x plan D1, D3).
import test from 'node:test';
import assert from 'node:assert/strict';
import { answerLines, compactAnswer, verdictIsError, verdictOf } from '../src/features/scripted/answer.js';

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
