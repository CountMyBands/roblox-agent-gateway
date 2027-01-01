// execFileOffThread (src/core/offThreadExec.js, APP_EXEC_OFF_MAIN_THREAD): execFile's answers, with the process started
// on a worker thread, so Windows' slow process starts never hold the main thread (2026-12-13 hub stalls).
import './temp.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { runChild } from '../src/core/childRun.js';

test('whileSilent: the time limit counts from the last output, and output a held thread had not read yet counts', async () => {
  const limits = { timeoutMs: 1000, stallMs: 1000, outputMaxBytes: 1e6, stderrKeepChars: 1000, inputChunkBytes: 1000 };
  const child = (code, o = {}) => runChild(spawn, limits, process.execPath, ['-e', code], { binary: true, ...o });
  const slow = "let n = 0; const t = setInterval(() => { process.stdout.write('x'); if (++n === 8) clearInterval(t); }, 300);";
  const moving = await child(slow, { whileSilent: true });
  assert.deepEqual([moving.problem, moving.stdout.toString()], [undefined, 'xxxxxxxx'], 'still printing after twice the limit');
  assert.equal((await child(slow)).problem, 'timed out after 1s', 'without it the limit is for the whole of it');
  assert.equal((await child('setInterval(() => {}, 1000)', { whileSilent: true })).problem, 'timed out after 1s', 'one that hangs is still stopped');
  // This thread stands still past the limit, as a slow process start or a PC out of memory holds it: the answer is there when it goes on.
  const held = child("process.stdout.write('answer')", { whileSilent: true });
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2500);
  const answer = await held;
  assert.deepEqual([answer.problem, answer.code, answer.stdout.toString()], [undefined, 0, 'answer']);
});
