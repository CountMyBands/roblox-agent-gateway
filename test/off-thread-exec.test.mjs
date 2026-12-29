// execFileOffThread (src/core/offThreadExec.js, APP_EXEC_OFF_MAIN_THREAD): execFile's answers, with the process started
// on a worker thread, so Windows' slow process starts never hold the main thread (2026-12-13 hub stalls).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileOffThread, offThreadPending } from '../src/core/offThreadExec.js';
import { runGit } from '../src/features/scripted/gitSources.js';

/** @param {string} file @param {string[]} args @param {object} [options] */
const run = (file, args, options = {}) => new Promise((resolve) => { execFileOffThread(file, args, options, (error, stdout, stderr) => resolve({ error, stdout, stderr })); });

test('stdout, stderr and the exit code come back as execFile gives them', async () => {
  const ok = await run(process.execPath, ['-e', 'process.stdout.write("out"); process.stderr.write("err")']);
  assert.deepEqual({ error: ok.error, stdout: ok.stdout, stderr: ok.stderr }, { error: null, stdout: 'out', stderr: 'err' });
  const failed = await run(process.execPath, ['-e', 'process.exit(3)']);
  assert.equal(failed.error?.code, 3);
  assert.equal(offThreadPending(), 0);
});

test('a missing program, a time limit and a cwd behave as in execFile', async () => {
  const missing = await run('no-such-program-anywhere', []);
  assert.equal(missing.error?.code, 'ENOENT');
  const slow = await run(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { timeout: 200 });
  assert.equal(slow.error?.killed, true, 'killed at the time limit');
  const here = await run(process.execPath, ['-e', 'process.stdout.write(process.cwd())'], { cwd: process.cwd() });
  assert.equal(here.stdout, process.cwd());
});

test('calls at once all get their own answers; git through runGit still answers', async () => {
  const all = await Promise.all([1, 2, 3, 4, 5].map((n) => run(process.execPath, ['-e', `process.stdout.write("${n}")`])));
  assert.deepEqual(all.map((r) => r.stdout), ['1', '2', '3', '4', '5']);
  const head = await runGit(['-C', process.cwd(), 'rev-parse', '--is-inside-work-tree']);
  assert.ok(head.code !== 0 || head.stdout.toString().trim() === 'true', 'a checkout answers true; an export without .git fails');
});

test('the main thread keeps running while the worker starts processes', async () => {
  let ticks = 0;
  const timer = setInterval(() => { ticks++; }, 5);
  await Promise.all(Array.from({ length: 4 }, () => run(process.execPath, ['-e', 'setTimeout(() => {}, 300)'])));
  clearInterval(timer);
  assert.ok(ticks > 20, `the main loop ticked ${ticks} times during the calls`);
});
