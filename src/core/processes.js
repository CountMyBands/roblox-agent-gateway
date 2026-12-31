// @ts-check
// Local processes, the same for every caller (the audit: three copies of "is this pid alive"; two process-tree
// killers that disagreed: the Studio link sent SIGKILL to the pid alone, so its children lived on; Rojo sent SIGTERM
// to the group and never followed up).
import { execFile } from 'node:child_process';
import { PROCESS_KILL_GRACE_MS, PROCESS_KILL_POLL_MS } from '../constants/machines.js';
import { timed } from './blockingSteps.js';
import { sleep as realSleep } from './sleep.js';

/**
 * Whether a process exists (signal 0 only asks; EPERM: it exists but is someone else's).
 * @param {number|null|undefined} pid @param {(pid: number, sig?: string|number) => *} [kill]
 */
export function pidAlive(pid, kill = process.kill.bind(process)) {
  if (!Number.isSafeInteger(pid) || /** @type {number} */ (pid) <= 0) return false;
  try { kill(/** @type {number} */ (pid), 0); return true; } catch (e) { return /** @type {*} */ (e)?.code === 'EPERM'; }
}

/**
 * Ends `pid` and its children; never throws. Windows: taskkill /T /F. Elsewhere: SIGTERM to its process group (the
 * pid alone when it leads none), then SIGKILL once PROCESS_KILL_GRACE_MS has passed and it is still there.
 * @param {number} pid
 * @param {{platform?: string, kill?: (pid: number, sig?: string|number) => *, exec?: typeof execFile, sleep?: (ms: number) => Promise<void>, graceMs?: number}} [o]
 * @returns {Promise<void>}
 */
export async function killProcessTree(pid, {
  platform = process.platform, kill = process.kill.bind(process), exec = execFile,
  sleep = realSleep, graceMs = PROCESS_KILL_GRACE_MS,
} = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  if (platform === 'win32') {
    await new Promise((resolve) => { timed('starting taskkill', () => exec('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve(undefined))); });
    return;
  }
  const signal = (/** @type {string} */ sig) => { try { kill(-pid, sig); } catch { try { kill(pid, sig); } catch { /* already gone */ } } };
  signal('SIGTERM');
  for (let waited = 0; waited < graceMs; waited += PROCESS_KILL_POLL_MS) {
    if (!pidAlive(pid, kill)) return;
    await sleep(PROCESS_KILL_POLL_MS);
  }
  if (pidAlive(pid, kill)) signal('SIGKILL');
}
