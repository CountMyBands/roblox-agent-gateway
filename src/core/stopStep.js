// @ts-check
// One step of stopping the gateway (the device link, a feature, the machines),
// never waited on longer than HEALTH_STOP_STEP_TIMEOUT_MS: a stop that never
// settles is logged by name and the gateway stops anyway, so an update or a
// test run never hangs on it.
import { HEALTH_STOP_STEP_TIMEOUT_MS } from '../constants/health.js';

/**
 * Runs one stop step; resolves when it settles or its time is up, never throws.
 * @param {string} name what is stopping, for the log
 * @param {() => unknown} work
 * @param {{activity: {decide: (d: *) => unknown}, timeoutMs?: number}} o
 * @returns {Promise<boolean>} false when the step ran over and was left behind
 */
export async function stopStep(name, work, { activity, timeoutMs = HEALTH_STOP_STEP_TIMEOUT_MS }) {
  /** @type {NodeJS.Timeout|undefined} */
  let timer;
  const finished = await Promise.race([
    Promise.resolve().then(work).then(() => true, () => true),
    new Promise((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); }),
  ]);
  clearTimeout(timer);
  if (!finished) {
    activity.decide({
      constant: 'health.HEALTH_STOP_STEP_TIMEOUT_MS', action: 'skip',
      summary: `Stopping the gateway: ${name} did not finish stopping within ${timeoutMs / 1000} s, so the gateway stopped without waiting for it`,
      detail: { step: name, timeoutMs },
    });
  }
  return /** @type {boolean} */ (finished);
}
