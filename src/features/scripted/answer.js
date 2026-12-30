// @ts-check
// run_playtest's answers to agents (the 10x plan D1, D3):
//   - a verdict: passed or failed (its tests ran: not an error), untested (they could not all run: an error, with
//     the reason, whose fault, and how often the run went back in line) or refused (nothing started: an error);
//   - a compact answer: the counts, then the failing case lines first (before them, that a copy was refused assets: PLAYTESTS_SCRIPTED_ASSETS_REFUSED_TEXT), console errors next and passing lines only
//     with verbose, as many as fit playtests.scripted.answerChars; the rest pages through playtest_result
//     {run, from}, and the whole answer is on the hub (full_answer).
// Pure functions: the run's full answer in, what the agent reads out.
import { faultFromText, isFault } from '../../core/fault.js';
import { fill } from '../../core/text.js';
import { PLAYTESTS_SCRIPTED_ANSWER_MIN_CHARS, PLAYTESTS_SCRIPTED_PAGE_TEXT, PLAYTESTS_SCRIPTED_UNTESTED_FAULT } from '../../constants/playtests.js';

/** @typedef {'passed'|'failed'|'untested'|'refused'} Verdict */
/** @typedef {import('../../core/fault.js').Fault} Fault */

/** Untested and refused are errors; passed and failed are the tests' own answer. @param {Verdict} v */
export const verdictIsError = (v) => v === 'untested' || v === 'refused';

/** The cases that did not pass in one game's result. @param {Record<string, *>} r */
const casesFailed = (r) => (Number(r?.units?.failed) || 0) + (Number(r?.suites?.failed) || 0);
/** Did any case run in one game's result? @param {Record<string, *>} r */
export const casesRan = (r) => casesFailed(r) + (Number(r?.units?.passed) || 0) + (Number(r?.suites?.passed) || 0) > 0;
/** A many-games answer ('all'). @param {Record<string, *>} v */
const isMany = (v) => Array.isArray(v?.failing) || Array.isArray(v?.passing);

/**
 * A finished run's verdict from its full answer: failed when any case failed (the tests answered, whatever else went
 * wrong), else untested when an error kept tests from running (or nothing ran at all), else passed. The fault is the one
 * the run gave where its error started, else the text's.
 * @param {Record<string, *>} value
 * @returns {{verdict: Verdict, reason?: string, fault: Fault}}
 */
export function verdictOf(value) {
  const games = isMany(value) ? [...(value.failing ?? [])] : [value];
  const cancelled = value?.cancelled === true;
  if (!cancelled && games.some((g) => casesFailed(g) > 0)) return { verdict: 'failed', fault: 'none' };
  const errors = [value?.error, ...(isMany(value) ? games.map((g) => g?.error) : [])].filter((e) => typeof e === 'string' && e);
  if (cancelled) return { verdict: 'untested', reason: errors[0] ?? 'cancelled', fault: 'yours' };
  if (errors.length) {
    const reason = errors.join('; ');
    const given = [value, ...games].map((g) => g?.fault).find((f) => isFault(f) && f !== 'none');
    return { verdict: 'untested', reason, fault: given ?? faultFromText(reason) ?? /** @type {Fault} */ (PLAYTESTS_SCRIPTED_UNTESTED_FAULT) };
  }
  if (isMany(value)) {
    if (!(value.passing ?? []).length) return { verdict: 'untested', reason: `no project has tests${(value.no_tests ?? []).length ? ` (${value.no_tests.join(', ')})` : ''}`, fault: 'yours' };
    return { verdict: 'passed', fault: 'none' };
  }
  if (value?.untested) return { verdict: 'untested', reason: String(value.untested), fault: 'yours' };
  if (!casesRan(value)) return { verdict: 'untested', reason: String(value?.manual_note ?? 'no test case ran'), fault: 'yours' };
  return { verdict: 'passed', fault: 'none' };
}

/** One case line with its trace under it, if any. @param {{line: string, trace?: string}} f */
const failureText = (f) => (f.trace ? `${f.line}\n${f.trace}` : f.line);

/**
 * Every line of a full answer in the order an agent reads them: failing cases first, then those not run, then console
 * errors, then known reds and skips with their reasons, then (with verbose) passing cases. A many-games answer names each game's lines.
 * @param {Record<string, *>} value @param {boolean} verbose @returns {string[]}
 */
export function answerLines(value, verbose) {
  const games = isMany(value) ? [...(value.failing ?? [])] : [value];
  const named = games.length > 1 || isMany(value);
  /** @param {Record<string, *>} g @param {string} line */
  const tag = (g, line) => (named ? `[${g?.project?.name ?? g?.project ?? '?'}] ${line}` : line);
  const failures = games.flatMap((g) => {
    const failed = [...(g?.units?.failures ?? []), ...(g?.suites?.failures ?? [])].map(failureText);
    return [...(failed.length ? g?.assets_refused ?? [] : []), ...failed].map((line) => tag(g, line));
  });
  const notRun = games.flatMap((g) => [...(g?.units?.not_run ?? []), ...(g?.suites?.not_run ?? [])].map((c) => tag(g, c.line)));
  const errors = games.flatMap((g) => (g?.errors ?? []).map((/** @type {string} */ e) => tag(g, `ERROR ${e}`)));
  const aside = games.flatMap((g) => [...(g?.units?.set_aside ?? []), ...(g?.suites?.set_aside ?? [])].map((c) => tag(g, c.line)));
  const passing = verbose
    ? games.flatMap((g) => [...(g?.units?.lines ?? []), ...(g?.suites?.lines ?? [])].filter((l) => !/^(FAIL|ERROR|TIMEOUT|SKIP|KNOWN RED|NOT RUN)\b/.test(String(l))).map((l) => tag(g, String(l))))
    : [];
  return [...failures, ...notRun, ...errors, ...aside, ...passing];
}

/** A part's counts; skipped and known red stand beside the passes, never in them (a run kept from before has neither). @param {Record<string, *>|null|undefined} s */
const counts = (s) => (s ? { passed: s.passed, failed: s.failed, ...(s.skipped != null ? { skipped: s.skipped, known_red: s.known_red } : {}), ...(s.not_run?.length ? { not_run: s.not_run.length } : {}), ...(s.seconds != null ? { seconds: s.seconds } : {}) } : undefined);

/** The fields a full answer carries that the compact one leaves to the full answer (or pages as lines). */
const LEFT_OUT = new Set(['units', 'suites', 'errors', 'copies', 'failing', 'passing', 'report', 'ok', 'run', 'state', 'verdict', 'reason', 'fault', 'requeued', 'verbose', 'other_place_suites', 'assets_refused']);

/**
 * Lines from `from` that fit in `budget` characters once added to `base`, at least one when any is left.
 * @param {Record<string, *>} base @param {string[]} lines @param {number} from @param {number} budget
 */
function fit(base, lines, from, budget) {
  const shown = [];
  let size = JSON.stringify({ ...base, lines: [] }).length;
  for (let i = from; i < lines.length; i++) {
    const add = JSON.stringify(lines[i]).length + 1;
    if (shown.length && size + add > budget) break;
    // One line longer than the whole budget is cut to fit, so even it never floods the agent.
    shown.push(size + add > budget ? `${lines[i].slice(0, Math.max(PLAYTESTS_SCRIPTED_ANSWER_MIN_CHARS, budget - size))}…` : lines[i]);
    size += add;
  }
  return shown;
}

/**
 * The compact answer for a finished run: verdict and counts first, then as many lines as fit in `budget`, and how to
 * read the rest (playtest_result {run, from}) and where the whole answer is.
 * @param {Record<string, *>} value  the run's full answer
 * @param {{run: string, budget: number, verbose: boolean, fullAnswer?: string|null, requeued?: number}} o
 * @returns {Record<string, *>}
 */
export function compactAnswer(value, { run, budget, verbose, fullAnswer = null, requeued = Number(value?.requeued) || 0 }) {
  const v = verdictOf(value);
  const many = isMany(value);
  /** @type {Record<string, *>} */
  const base = {
    ok: v.verdict === 'passed', verdict: v.verdict, run, state: v.verdict,
    // What the run was asked for is not what its caller had when it asked: said before what it found.
    ...(value?.asked_changed ? { asked_changed: value.asked_changed } : {}),
    ...(v.reason ? { reason: v.reason } : {}), ...(v.fault !== 'none' ? { fault: v.fault } : {}),
    // Whether it went back in line (a crashed or lost copy, a machine that could not run it): said on every untested run.
    ...(v.verdict === 'untested' || requeued ? { requeued } : {}),
  };
  if (many) {
    base.projects = [
      ...(value.failing ?? []).map((/** @type {Record<string, *>} */ g) => ({ project: g?.project?.name ?? g?.project, ok: false, ...(g?.asked_changed ? { asked_changed: g.asked_changed } : {}), ...(counts(g.units) ? { units: counts(g.units) } : {}), ...(counts(g.suites) ? { suites: counts(g.suites) } : {}), ...(g.error ? { error: g.error } : {}) })),
      ...(value.passing ?? []).map((/** @type {Record<string, *>} */ p) => ({ project: p.project, ok: true, ...(p.asked_changed ? { asked_changed: p.asked_changed } : {}), units: p.units, suites: p.suites })),
    ];
  } else {
    if (value.units) base.units = counts(value.units);
    if (value.suites) base.suites = counts(value.suites);
  }
  for (const [k, x] of Object.entries(value ?? {})) if (!LEFT_OUT.has(k) && !(k in base)) base[k] = x;
  // Every file that changed since the call, by name (in the whole answer; the first few are in changed_since_call).
  if (base.code?.changed_files) base.code = { ...base.code, changed_files: undefined };
  // Each copy without its timing and sync details (in the whole answer).
  if (Array.isArray(value?.copies)) base.copies = value.copies.map((/** @type {Record<string, *>} */ { timing: _t, code_check: _c, place_file: _p, rojo_sync: _s, resynced: _r, assets_refused: _a, ...c }) => c);
  if (value?.report) base.report = value.report;
  if (fullAnswer) base.full_answer = fullAnswer;
  const lines = answerLines(value, verbose);
  const shown = fit(base, lines, 0, budget);
  return withMore({ ...base, ...(lines.length ? { lines: shown } : {}) }, run, shown.length, lines.length);
}

/**
 * One page of a finished run's lines, from `from` (playtest_result {run, from}).
 * @param {Record<string, *>} value @param {{run: string, from: number, budget: number, verbose: boolean}} o
 */
export function pageAnswer(value, { run, from, budget, verbose }) {
  const v = verdictOf(value);
  const lines = answerLines(value, verbose);
  const start = Math.max(0, Math.min(Math.trunc(from) || 0, lines.length));
  const base = { ok: v.verdict === 'passed', verdict: v.verdict, run, from: start, of: lines.length };
  const shown = fit(base, lines, start, budget);
  return withMore({ ...base, lines: shown }, run, start + shown.length, lines.length);
}

/** Adds `more` when lines are left after `next`. @param {Record<string, *>} answer @param {string} run @param {number} next @param {number} total */
function withMore(answer, run, next, total) {
  if (next >= total) return answer;
  return { ...answer, more: { from: next, of: total, next: fill(PLAYTESTS_SCRIPTED_PAGE_TEXT, { run, from: next }) } };
}
