// @ts-check
// The one place the place hosts start processes: PowerShell, sh and ssh for
// a machine's OS side. Everything else in src/machines/hosts/ takes this as
// an injected `run`, so tests pass a fake and never start anything.
//
// run(command, args, {input, timeoutMs, stallMs, binary, detached, hold}):
//   - answers {code, stdout, stderr, problem?} once the process has exited;
//     problem says why the runner killed it (the time limit, or input that
//     stopped being taken). It rejects only when the process can't start.
//   - input: bytes fed on stdin in chunks. When nothing more is taken off
//     stdin for stallMs, it is killed at once with how far it got, instead
//     of waiting out the whole time limit.
//   - binary: stdout as raw bytes (a capture file); otherwise text, capped.
//   - detached: started in its own process group, not waited for: {pid}.
//   - hold: an AbortSignal; it runs with its stdin open and no time limit until the signal aborts, then its stdin
//     ends and, if it is still running STUDIO_HOST_HOLD_END_GRACE_MS later, it is killed.
// v2: lib/place-hosts.js:181-255 (execCapture, execBinary, execWithInput), 433-441 (detached spawn).
import { spawn } from 'node:child_process';
import {
  STUDIO_HOST_HOLD_END_GRACE_MS, STUDIO_HOST_INPUT_CHUNK_BYTES, STUDIO_HOST_OUTPUT_MAX_BYTES, STUDIO_HOST_RUN_TIMEOUT_MS, STUDIO_HOST_STDERR_KEEP_CHARS,
} from '../../constants/launches.js';
import { TEST_COPIES_DELIVER_STALL_MS } from '../../constants/testCopies.js';

/** @typedef {import('./common.js').Run} Run */

/**
 * The real runner.
 * @param {{spawnImpl?: typeof spawn}} [o]  spawnImpl: for the runner's own tests only
 * @returns {Run}
 */
export function createProcessRunner({ spawnImpl = spawn } = {}) {
  return (command, args, { input, timeoutMs = STUDIO_HOST_RUN_TIMEOUT_MS, stallMs = TEST_COPIES_DELIVER_STALL_MS, binary = false, detached = false, hold } = {}) => {
    if (hold) {
      return new Promise((resolve, reject) => {
        const child = spawnImpl(command, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        /** @type {NodeJS.Timeout|null} */
        let kill = null;
        const end = () => {
          child.stdin?.end();
          kill = setTimeout(() => { child.kill(); }, STUDIO_HOST_HOLD_END_GRACE_MS);
          kill.unref?.();
        };
        child.stdin?.on('error', () => {}); // the close handler reports how it ended
        child.stdout?.on('data', (/** @type {Buffer} */ chunk) => { stdout = (stdout + chunk).slice(-STUDIO_HOST_STDERR_KEEP_CHARS); });
        child.stderr?.on('data', (/** @type {Buffer} */ chunk) => { stderr = (stderr + chunk).slice(-STUDIO_HOST_STDERR_KEEP_CHARS); });
        child.once('error', (error) => { hold.removeEventListener('abort', end); reject(error); });
        child.once('close', (code) => {
          hold.removeEventListener('abort', end);
          if (kill) clearTimeout(kill);
          resolve({ code, stdout, stderr });
        });
        if (hold.aborted) end(); else hold.addEventListener('abort', end, { once: true });
      });
    }
    if (detached) {
      return new Promise((resolve, reject) => {
        // Its own process group, outside the gateway's job object: a gateway
        // restart or update cannot take it down.
        const child = spawnImpl(command, args, { detached: true, stdio: 'ignore', windowsHide: false });
        child.once('error', reject);
        child.once('spawn', () => { child.unref(); resolve({ code: null, stdout: '', stderr: '', pid: child.pid }); });
      });
    }
    return new Promise((resolve, reject) => {
      const child = spawnImpl(command, args, { windowsHide: true, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
      /** @type {Buffer[]} */
      const chunks = [];
      let size = 0;
      let stderr = '';
      /** @type {string|null} */
      let problem = null;
      let sent = 0;
      let lastProgress = Date.now();
      const total = input ? input.length : 0;
      const progress = () => (input ? ` (${sent} of ${total} bytes sent)` : '');
      /** @param {string} message */
      const stop = (message) => { if (!problem) { problem = message; child.kill(); } };
      const timer = setTimeout(() => stop(`timed out after ${Math.round(timeoutMs / 1000)}s${progress()}`), timeoutMs);
      const watchdog = input ? setInterval(() => {
        if (sent < total && Date.now() - lastProgress > stallMs) stop(`the transfer stalled: ${sent} of ${total} bytes sent, nothing more taken for ${Math.round(stallMs / 1000)}s`);
      }, Math.min(1000, stallMs)) : null;
      const done = () => { clearTimeout(timer); if (watchdog) clearInterval(watchdog); };

      child.stdout?.on('data', (/** @type {Buffer} */ chunk) => {
        if (!binary && size + chunk.length > STUDIO_HOST_OUTPUT_MAX_BYTES) { stop(`printed more than ${STUDIO_HOST_OUTPUT_MAX_BYTES} bytes`); return; }
        chunks.push(chunk);
        size += chunk.length;
      });
      child.stderr?.on('data', (/** @type {Buffer} */ chunk) => { stderr = (stderr + chunk).slice(-STUDIO_HOST_STDERR_KEEP_CHARS); });
      child.once('error', (error) => { done(); reject(error); });
      child.once('close', (code) => {
        done();
        const out = Buffer.concat(chunks);
        resolve({ code, stdout: binary ? out : out.toString('utf8'), stderr, ...(problem ? { problem } : {}) });
      });

      if (input && child.stdin) {
        const stdin = child.stdin;
        stdin.on('error', () => {}); // the close handler reports why
        const pump = () => {
          while (sent < total) {
            const chunk = input.subarray(sent, sent + STUDIO_HOST_INPUT_CHUNK_BYTES);
            sent += chunk.length;
            if (!stdin.write(chunk)) {
              stdin.once('drain', () => { lastProgress = Date.now(); pump(); });
              return;
            }
            lastProgress = Date.now();
          }
          stdin.end();
        };
        pump();
      }
    });
  };
}
