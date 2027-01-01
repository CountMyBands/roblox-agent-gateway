// @ts-check
// The process runner's body (src/machines/hosts/run.js), as one function that uses nothing from outside itself: no
// imports, no outer names, only what it is passed and the globals every thread has. The app runs it on the worker
// thread of src/core/offThreadExec.js (its source is the worker's code, so there is one runner, never a copy), and
// in-thread when a test passes its own spawn. What run.js documents (input, stall, time limit, binary, detached) is
// all here.

/**
 * @typedef {{timeoutMs: number, stallMs: number, outputMaxBytes: number, stderrKeepChars: number, inputChunkBytes: number}} ChildLimits
 * @typedef {{input?: Buffer|null, timeoutMs?: number, stallMs?: number, binary?: boolean, detached?: boolean, whileSilent?: boolean, env?: Record<string, string>}} ChildOptions  env: added to this process's own; whileSilent: the time limit counts from the last output, not from the start
 * @typedef {{code: number|null, stdout: string|Buffer, stderr: string, problem?: string, pid?: number}} ChildResult
 */

/**
 * Start one process and answer once it has exited (or, detached, once it started). Rejects only when it cannot start.
 * @param {*} spawn  child_process.spawn, or a test's own
 * @param {ChildLimits} limits
 * @param {string} command @param {string[]} args @param {ChildOptions} [o]
 * @returns {Promise<ChildResult>}
 */
export function runChild(spawn, limits, command, args, o = {}) {
  const { input = null, timeoutMs = limits.timeoutMs, stallMs = limits.stallMs, binary = false, detached = false, whileSilent = false, env } = o;
  if (detached) {
    return new Promise((resolve, reject) => {
      // Its own process group, outside the gateway's job object: a gateway restart or update cannot take it down.
      const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: false });
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve({ code: null, stdout: '', stderr: '', pid: child.pid }); });
    });
  }
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'], ...(env ? { env: { ...process.env, ...env } } : {}) });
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
    const expired = () => stop(`timed out after ${Math.round(timeoutMs / 1000)}s${progress()}`);
    // A thread that was held past the limit finds its timer due before it has read what the process printed meanwhile: that is read first.
    const timer = setTimeout(() => {
      if (!whileSilent) { expired(); return; }
      const had = chunks.length;
      setImmediate(() => { if (chunks.length === had && child.exitCode === null) expired(); });
    }, timeoutMs);
    const watchdog = input ? setInterval(() => {
      if (sent < total && Date.now() - lastProgress > stallMs) stop(`the transfer stalled: ${sent} of ${total} bytes sent, nothing more taken for ${Math.round(stallMs / 1000)}s`);
    }, Math.min(1000, stallMs)) : null; // not-a-rule: the watchdog looks once a second, or at the stall limit when shorter
    const done = () => { clearTimeout(timer); if (watchdog) clearInterval(watchdog); };

    child.stdout?.on('data', (/** @type {Buffer} */ chunk) => {
      if (!binary && size + chunk.length > limits.outputMaxBytes) { stop(`printed more than ${limits.outputMaxBytes} bytes`); return; }
      chunks.push(chunk);
      size += chunk.length;
      if (whileSilent) timer.refresh();
    });
    child.stderr?.on('data', (/** @type {Buffer} */ chunk) => { stderr = (stderr + chunk).slice(-limits.stderrKeepChars); });
    child.once('error', (/** @type {Error} */ error) => { done(); reject(error); });
    child.once('close', (/** @type {number|null} */ code) => {
      done();
      const out = Buffer.concat(chunks);
      resolve({ code, stdout: binary ? out : out.toString('utf8'), stderr, ...(problem ? { problem } : {}) });
    });

    if (input && child.stdin) {
      const stdin = child.stdin;
      stdin.on('error', () => {}); // the close handler reports why
      const pump = () => {
        while (sent < total) {
          const chunk = input.subarray(sent, sent + limits.inputChunkBytes);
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
}
