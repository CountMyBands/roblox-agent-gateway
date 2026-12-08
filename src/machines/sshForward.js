// @ts-check
// One ssh port forward kept up on its own (the 2026-12-08 audit: Rojo's tunnel and the relay's forward ran the same
// loop in two copies). It is its own `ssh -N` process: started, watched on stderr for the line that says the forward is
// up, retried with a doubling wait after a drop (reset once it held for `steadyMs`), and stopped on request. The
// callers say which ssh arguments, which lines mean up or failed, and what to log; spawn is injectable, so tests never
// run ssh.
//
// state(): "starting" until ssh reports the forward, then "up"; "down" between attempts; "stopped" after stop().
// error(): ssh's last word on a failed attempt.
import { spawn as spawnProcess } from 'node:child_process';
import { doubled } from '../core/backoff.js';
import { errorText } from '../core/text.js';

/**
 * @typedef {'starting'|'up'|'down'|'stopped'} ForwardState
 * @typedef {{stderr?: import('node:events').EventEmitter & {setEncoding?: (e: string) => void}, on: (event: string, fn: (...a: *[]) => void) => *, kill: () => *}} ChildLike
 * @typedef {(command: string, args: string[], options: object) => ChildLike} Spawn
 */

/**
 * @param {{command: string, args: string[], env?: NodeJS.ProcessEnv, up: RegExp, failed: RegExp,
 *   retryMinMs: number, retryMaxMs: number, steadyMs: number,
 *   said: {up: () => string, dropped: (error: string) => string, failed: (error: string) => string},
 *   log?: (message: string) => void, onRetry?: (o: {delayMs: number, error: string|null}) => void,
 *   spawn?: Spawn, now?: () => number}} o
 */
export function createSshForward({
  command, args, env = process.env, up, failed, retryMinMs, retryMaxMs, steadyMs, said,
  log = () => {}, onRetry = () => {}, spawn = /** @type {Spawn} */ (/** @type {*} */ (spawnProcess)), now = Date.now,
}) {
  /** @type {ChildLike|null} */
  let child = null;
  /** @type {ForwardState} */
  let state = 'down';
  /** @type {string|null} */
  let error = null;
  /** @type {NodeJS.Timeout|null} */
  let timer = null;
  let backoff = retryMinMs;
  let stopped = false;
  let startedAt = 0;
  let attempts = 0;

  function attempt() {
    timer = null;
    if (stopped) return;
    state = 'starting';
    startedAt = now();
    attempts += 1;
    let lastLine = '';
    /** @type {ChildLike} */
    let proc;
    try {
      proc = spawn(command, args, { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (e) {
      error = errorText(e);
      retry();
      return;
    }
    child = proc;
    proc.stderr?.setEncoding?.('utf8');
    proc.stderr?.on('data', (/** @type {*} */ chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (!line.trim()) continue;
        if (up.test(line)) {
          if (state !== 'up') log(said.up());
          state = 'up';
          error = null;
        } else if (failed.test(line)) {
          lastLine = line.replace(/^debug\d:\s*/, '').trim();
        }
      }
    });
    proc.on('error', (/** @type {Error} */ e) => { lastLine = e.message; });
    proc.on('exit', (/** @type {number|null} */ code) => {
      if (child === proc) child = null;
      if (stopped) return;
      const wasUp = state === 'up';
      error = lastLine || `ssh exited with code ${code}`;
      state = 'down';
      log(wasUp ? said.dropped(error) : said.failed(error));
      if (now() - startedAt >= steadyMs) backoff = retryMinMs;
      retry();
    });
  }

  function retry() {
    if (stopped || timer) return;
    state = 'down';
    const delay = backoff;
    backoff = doubled(backoff, retryMaxMs);
    onRetry({ delayMs: delay, error });
    timer = setTimeout(attempt, delay);
    timer.unref?.();
  }

  return {
    start() { stopped = false; if (!child && !timer) attempt(); },
    stop() {
      stopped = true;
      state = 'stopped';
      if (timer) { clearTimeout(timer); timer = null; }
      if (child) { try { child.kill(); } catch { /* already gone */ } child = null; }
    },
    /** @returns {ForwardState} */
    state: () => state,
    error: () => error,
    attempts: () => attempts,
  };
}
