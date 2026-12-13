// @ts-check
// The one place the place hosts start processes: PowerShell and sh for this
// PC's OS side. Everything else in src/machines/hosts/ takes this as
// an injected `run`, so tests pass a fake and never start anything.
//
// run(command, args, {input, timeoutMs, stallMs, binary, detached}):
//   - answers {code, stdout, stderr, problem?} once the process has exited;
//     problem says why the runner killed it (the time limit, or input that
//     stopped being taken). It rejects only when the process can't start.
//   - input: bytes fed on stdin in chunks. When nothing more is taken off
//     stdin for stallMs, it is killed at once with how far it got, instead
//     of waiting out the whole time limit.
//   - binary: stdout as raw bytes (a capture file); otherwise text, capped.
//   - detached: started in its own process group, not waited for: {pid}.
// The work itself is src/core/childRun.js, run on the process worker thread
// (src/core/offThreadExec.js, APP_EXEC_OFF_MAIN_THREAD) so a slow process
// start never holds the app's main thread; a test's own spawn runs in-thread.
// v2: lib/place-hosts.js:181-255 (execCapture, execBinary, execWithInput), 433-441 (detached spawn).
import { spawn } from 'node:child_process';
import { APP_EXEC_OFF_MAIN_THREAD } from '../../constants/app.js';
import {
  STUDIO_HOST_INPUT_CHUNK_BYTES, STUDIO_HOST_OUTPUT_MAX_BYTES, STUDIO_HOST_RUN_TIMEOUT_MS, STUDIO_HOST_STDERR_KEEP_CHARS,
} from '../../constants/launches.js';
import { TEST_COPIES_DELIVER_STALL_MS } from '../../constants/testCopies.js';
import { runChild } from '../../core/childRun.js';
import { runOffThread } from '../../core/offThreadExec.js';

/** @typedef {import('./common.js').Run} Run */

/** @type {import('../../core/childRun.js').ChildLimits} */
const LIMITS = {
  timeoutMs: STUDIO_HOST_RUN_TIMEOUT_MS,
  stallMs: TEST_COPIES_DELIVER_STALL_MS,
  outputMaxBytes: STUDIO_HOST_OUTPUT_MAX_BYTES,
  stderrKeepChars: STUDIO_HOST_STDERR_KEEP_CHARS,
  inputChunkBytes: STUDIO_HOST_INPUT_CHUNK_BYTES,
};

/**
 * The real runner.
 * @param {{spawnImpl?: typeof spawn}} [o]  spawnImpl: for the runner's own tests only (runs in-thread)
 * @returns {Run}
 */
export function createProcessRunner({ spawnImpl } = {}) {
  const offThread = !spawnImpl && APP_EXEC_OFF_MAIN_THREAD;
  return (command, args, options = {}) => (offThread
    ? runOffThread(LIMITS, command, args, options)
    : runChild(spawnImpl ?? spawn, LIMITS, command, args, options));
}
