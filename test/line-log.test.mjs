// core/lineLog.js: the one line-log writer. Its sync mode (the rules history, a Rojo server's text log) and its
// keep-the-newest-lines cap (the Rojo log, which the server's own output appends to as well). A temp folder only.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLineLog } from '../src/core/lineLog.js';

/** @param {*} t */
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-line-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('sync: a JSON line and a text line are on disk the moment append returns, byte for byte', (t) => {
  const file = path.join(tempDir(t), 'sub', 'log.jsonl');
  const log = createLineLog(file, { sync: true });
  log.append({ rule: 'a', to: 1 });
  assert.equal(fs.readFileSync(file, 'utf8'), '{"rule":"a","to":1}\n');
  log.appendText('[2026-12-08T00:00:00.000Z] [gateway] Started');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"rule":"a","to":1}\n[2026-12-08T00:00:00.000Z] [gateway] Started\n');
});

test('sync: a failed append throws, as fs.appendFileSync did', (t) => {
  const dir = tempDir(t);
  const log = createLineLog(dir, { sync: true }); // a folder, not a file: the append fails
  assert.throws(() => log.append({ x: 1 }));
});

test('keepLines: past maxBytes the file keeps its newest lines in place, counting lines another writer added', (t) => {
  const file = path.join(tempDir(t), 'server.log');
  const log = createLineLog(file, { sync: true, maxBytes: 100, keepLines: 3 }); // not-a-rule: a log a few lines long
  fs.writeFileSync(file, 'server out 1\nserver out 2\n'); // the server's own output
  for (let i = 0; i < 6; i += 1) log.appendText(`[t] [gateway] line ${i} ${'y'.repeat(10)}`); // not-a-rule: lines enough to pass it
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  assert.ok(!fs.existsSync(`${file}.old`), 'trimmed in place, not moved aside');
  assert.ok(lines.length <= 4, 'at most keepLines plus the line after the trim'); // not-a-rule: 3 kept + 1
  assert.match(lines.at(-1) ?? '', /line 5 /, 'the newest line stays');
});

test('queued appends keep their order and flush() waits for them', async (t) => {
  const file = path.join(tempDir(t), 'q.jsonl');
  const log = createLineLog(file);
  for (let i = 0; i < 5; i += 1) log.append({ i }); // not-a-rule: a few lines
  await log.flush();
  assert.deepEqual(fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l).i), [0, 1, 2, 3, 4]);
});
