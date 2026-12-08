// @ts-check
// run_playtest's completion message: when a background run ends, one short message to the T3 thread its caller named
// (notify_thread), through T3 Code's own command, `t3 thread send <thread> -` with the message on stdin. T3 queues it
// as the thread's next turn and interrupts nothing. The command is playtests.scripted.notifyCli, or T3's own where T3
// installs it (PLAYTESTS_SCRIPTED_NOTIFY_CLI_HOME). Spawned hidden (windowsHide), never through a shell string that
// carries anything but the checked command path and thread id.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn as nodeSpawn } from 'node:child_process';
import { PLAYTESTS_SCRIPTED_NOTIFY_CLI_HOME, PLAYTESTS_SCRIPTED_NOTIFY_THREAD_PATTERN, PLAYTESTS_SCRIPTED_NOTIFY_TIMEOUT_MS } from '../../constants/playtests.js';

const THREAD = new RegExp(PLAYTESTS_SCRIPTED_NOTIFY_THREAD_PATTERN);
/** Characters that would change a cmd.exe command line even inside quotes. */
const CMD_UNSAFE = /["%^&|<>\r\n]/;

/**
 * @typedef {{ok: true, cli: string}|{ok: false, why: string}} CliCheck
 * @typedef {{ok: boolean, error?: string}} SendResult
 */

/**
 * @param {object} o
 * @param {() => string} o.setting  playtests.scripted.notifyCli's value
 * @param {typeof nodeSpawn} [o.spawn]
 * @param {string} [o.home]
 * @param {string} [o.platform]
 * @param {(p: string) => boolean} [o.exists]
 * @param {Record<string, string|undefined>} [o.env]
 */
export function createNotifier({ setting, spawn = nodeSpawn, home = os.homedir(), platform = process.platform, exists = (p) => fs.existsSync(p), env = process.env }) {
  /** The t3 command to use, or why there is none. @returns {CliCheck} */
  function cli() {
    const set = String(setting() ?? '').trim();
    const where = set
      ? (set === '~' || set.startsWith('~/') || set.startsWith('~\\') ? path.join(home, set.slice(1)) : set)
      : path.join(home, platform === 'win32' ? PLAYTESTS_SCRIPTED_NOTIFY_CLI_HOME.win32 : PLAYTESTS_SCRIPTED_NOTIFY_CLI_HOME.other);
    if (platform === 'win32' && CMD_UNSAFE.test(where)) return { ok: false, why: `the T3 command path '${where}' has a character a command line can't carry safely (" % ^ & | < >); set playtests.scripted.notifyCli to another path` };
    if (!exists(where)) return { ok: false, why: `T3 Code's t3 command is not at ${where}${set ? ' (playtests.scripted.notifyCli)' : " (T3's own place; set playtests.scripted.notifyCli if it is elsewhere)"}` };
    return { ok: true, cli: where };
  }

  /** Whether a thread id may go on the command line. @param {*} thread */
  const validThread = (thread) => typeof thread === 'string' && THREAD.test(thread);

  /**
   * Sends one message to a thread. Never throws: the answer says what happened.
   * @param {string} thread @param {string} text @returns {Promise<SendResult>}
   */
  function send(thread, text) {
    if (!validThread(thread)) return Promise.resolve({ ok: false, error: `not a T3 thread id: ${String(thread).slice(0, 80)}` });
    const found = cli();
    if (!found.ok) return Promise.resolve({ ok: false, error: found.why });
    return new Promise((resolve) => {
      /** @type {import('node:child_process').ChildProcess} */
      let child;
      try {
        child = platform === 'win32'
          // A .cmd runs only through cmd.exe; /s keeps the outer quotes, so only the checked path and id are on it.
          ? spawn(env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `""${found.cli}" thread send ${thread} -"`], { windowsHide: true, windowsVerbatimArguments: true, stdio: ['pipe', 'ignore', 'pipe'] })
          : spawn(found.cli, ['thread', 'send', thread, '-'], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
      } catch (e) {
        resolve({ ok: false, error: `could not start the t3 command: ${/** @type {Error} */ (e).message}` });
        return;
      }
      let err = '';
      let settled = false;
      const finish = (/** @type {SendResult} */ r) => { if (settled) return; settled = true; clearTimeout(timer); resolve(r); };
      const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } finish({ ok: false, error: `the t3 command gave no answer in ${PLAYTESTS_SCRIPTED_NOTIFY_TIMEOUT_MS / 1000} s` }); }, PLAYTESTS_SCRIPTED_NOTIFY_TIMEOUT_MS); // not-a-rule: ms to s
      timer.unref?.();
      child.stderr?.on('data', (d) => { err += String(d); });
      child.on('error', (e) => finish({ ok: false, error: `could not start the t3 command: ${e.message}` }));
      child.on('close', (code) => finish(code === 0 ? { ok: true } : { ok: false, error: `the t3 command exited ${code}${err.trim() ? `: ${err.trim().split('\n')[0]}` : ''}` }));
      child.stdin?.on('error', () => { /* the command ended first: its exit says why */ });
      child.stdin?.end(text);
    });
  }

  return { cli, validThread, send };
}

/** @typedef {ReturnType<typeof createNotifier>} Notifier */
