// @ts-check
// What a settings change does at once (api.js onRulesChanged): the rules that
// apply immediately but live in long-running pieces are put into effect here.
//   playtests.*         the playtest queue re-reads its rules
//   devices.allowLan    the device port opens or closes on the LAN (v2's toggle re-listened at once)
//   devices.port        applies at the next start; connected apps are told the new port now (deviceLink portChanged)
//   devices.routes      each connected app whose route list changed gets its new one (deviceLink routesChanged)
//   machines.enabled    a machine turned off is disconnected; one turned on connects
//   rojo.maySync, rojo.mayHost, rojo.links.allowed
//                       a Rojo lease the rules now refuse is released, a Decision naming the rule
// Each step stands alone: one failing is recorded and the rest still run.
import { errorText } from '../machines/backend.js';

/**
 * @param {{
 *   rules: import('../rules/registry.js').Registry, activity: import('./activity.js').Activity,
 *   backends: () => Iterable<{id: string, enabled: boolean, state: string, start: () => void, stop: (o?: {disabled?: boolean}) => Promise<void>}>,
 *   devices?: {setLan: (lan: boolean) => Promise<*>, portChanged?: () => void, routesChanged?: () => void}|null,
 *   rojo?: {revalidateLeases: () => string[]}|null,
 *   playtests?: {rulesChanged: () => void}|null,
 * }} o
 * @returns {() => Promise<void>} call after every settings change; never throws
 */
export function createRulesApplier({ rules, activity, backends, devices = null, rojo = null, playtests = null }) {
  let lan = rules.get('devices.allowLan') !== false;
  let devicePort = rules.get('devices.port');

  /** @param {string} what @param {() => unknown} fn */
  const step = async (what, fn) => {
    try { await fn(); } catch (e) { activity.event({ type: 'setting', message: `could not apply the settings change to ${what}: ${errorText(e)}` }); }
  };

  return async function applyRules() {
    await step('the playtest queue', () => playtests?.rulesChanged());
    await step('the device port', async () => {
      const want = rules.get('devices.allowLan') !== false;
      if (want === lan) return;
      lan = want;
      await devices?.setLan(want);
    });
    await step('the paired apps', () => {
      const want = rules.get('devices.port');
      if (want === devicePort) return;
      devicePort = want;
      devices?.portChanged?.();
    });
    await step('the route lists', () => devices?.routesChanged?.());
    for (const b of [...backends()]) {
      await step(`machine '${b.id}'`, async () => {
        if (!b.enabled && b.state !== 'disabled') {
          await b.stop({ disabled: true });
          activity.event({ type: 'machine', machine: b.id, message: 'turned off in Settings: disconnected' });
        } else if (b.enabled && b.state === 'disabled') {
          b.start();
          activity.event({ type: 'machine', machine: b.id, message: 'turned on in Settings: connecting' });
        }
      });
    }
    await step('the Rojo leases', () => rojo?.revalidateLeases());
  };
}
