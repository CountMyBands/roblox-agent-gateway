// Problems with the gateway itself (src/features/problems): what agents report with report_gateway_problem, kept in
// <data>/problems.json and read at GET /api/problems.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from './helpers.mjs';
import { createProblemStore } from '../src/features/problems/store.js';
import { PROBLEMS_FILE, PROBLEMS_REPORTS_KEPT, PROBLEMS_TEXT_CHARS } from '../src/constants/app.js';

const text = (/** @type {*} */ r) => r.content.map((/** @type {*} */ c) => c.text).join('');

/** A store on a clock that moves a second per look. @param {string} [dataDir] */
function storeIn(dataDir = tmpDir()) {
  let t = Date.parse('2026-12-27T10:00:00.000Z');
  return { dataDir, store: createProblemStore({ dataDir, now: () => (t += 1000) }) };
}

test('secrets are cut out of a report, a long one is cut, and the list never grows for ever', () => {
  const { dataDir, store } = storeIn();
  store.report({ text: `The window opened at http://127.0.0.1:4000/#admin=abc123 with Bearer xyz789. ${'x'.repeat(PROBLEMS_TEXT_CHARS)}`, tool: 'token=qwe456', gateway: '3.0.0' });
  const raw = fs.readFileSync(path.join(dataDir, PROBLEMS_FILE), 'utf8');
  assert.doesNotMatch(raw, /abc123|xyz789|qwe456/);
  assert.equal(store.reports()[0].text.length, PROBLEMS_TEXT_CHARS);
  for (let i = 0; i < PROBLEMS_REPORTS_KEPT; i++) store.report({ text: `problem ${i}`, gateway: '3.0.0' });
  assert.equal(store.reports().length, PROBLEMS_REPORTS_KEPT);
  assert.equal(store.reports().at(-1)?.text, 'problem 0', 'the oldest went');
});
