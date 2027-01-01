#!/usr/bin/env node
// npm test: every test file, one at a time, at below-normal CPU priority, with no console window.
//
// Workers run `npm run check` on the hub while the gateway app is live there. At normal priority several checks at once
// starved the app's main process (2026-12-08 01:55Z: "main process was busy" ~2 s of every 3 while checks ran, and the
// user saw the gateway lag). The priority is set on this process before node --test starts, so node --test and every
// test file's own process inherit it; the app always wins the CPU over a check.
//
// The run's temp files live in one folder of its own, removed when the run ends (test/temp.mjs).
//
//   node scripts/run-tests.mjs [node --test args…]     (default: test/*.test.mjs)
import '../test/temp.mjs';
import os from 'node:os';
import { spawn } from 'node:child_process';

/** CPU priority for the whole test run (os.constants.priority): below normal, so the live app is never starved. */
const PRIORITY = os.constants.priority.PRIORITY_BELOW_NORMAL;
/** Test files run one at a time: tests share fixed ports and temp folders, and one file at a time keeps the load to one core. */
const CONCURRENCY = 1;
/** Test files when none are named. */
const FILES = Object.freeze(['test/*.test.mjs']);

try {
  os.setPriority(PRIORITY);
} catch (e) {
  console.warn(`[test] could not lower the test run's CPU priority (${/** @type {Error} */ (e).message}); running at normal priority`);
}

const args = process.argv.slice(2);
const child = spawn(process.execPath, ['--test', `--test-concurrency=${CONCURRENCY}`, ...(args.length ? args : FILES)], {
  stdio: 'inherit',
  windowsHide: true,
});
// Stopped: node --test and its test files end first, so the temp folder is free to remove.
for (const signal of /** @type {NodeJS.Signals[]} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
child.on('error', (e) => {
  console.error(`[test] could not start node --test: ${e.message}`);
  process.exit(1);
});
