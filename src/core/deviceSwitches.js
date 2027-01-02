// @ts-check
// What a paired device may do, for its dashboard (api.js) and for its agents' tool calls (router.js): the switches the hub
// gives it, DEVICES_PERMISSIONS. The hub's own agents ask for none. Which device a call comes from is its link's to say
// (clients.deviceOf), never an argument's.
import { RuleRefusal } from '../rules/decision.js';
import { DEVICES_OTHER_MACHINE_SETTINGS, DEVICES_OWN_MACHINE_SETTINGS, DEVICES_TOOL_PERMISSIONS } from '../constants/devices.js';

/** @typedef {{rule?: *, scope?: *, target?: *}} SettingRef a setting's value: everywhere, or a machine's own (target) */

const ALL_SETTINGS = 'devices.canChangeSettings';

/**
 * The switch a device needs to change a value: none for its own machine's own settings (DEVICES_OWN_MACHINE_SETTINGS),
 * one of DEVICES_OTHER_MACHINE_SETTINGS for another device's, else the one for all settings, which covers every value.
 * @param {SettingRef|null} ref null: nobody knows which value it is @param {string} device @param {(machine: string) => boolean} isOther whether a machine is another paired device
 * @returns {string|null}
 */
export function settingPermission(ref, device, isOther) {
  if (ref?.scope !== 'machine') return ALL_SETTINGS;
  const target = String(ref.target ?? '');
  if (target === device && DEVICES_OWN_MACHINE_SETTINGS.includes(ref.rule)) return null;
  if (!isOther(target) || !Object.hasOwn(DEVICES_OTHER_MACHINE_SETTINGS, ref.rule)) return ALL_SETTINGS;
  return /** @type {Record<string, string>} */ (DEVICES_OTHER_MACHINE_SETTINGS)[ref.rule];
}

/** What a call that undoes or resets is about: the recorded change it names, else the value. @param {*} id @param {SettingRef} named @param {(id: string) => SettingRef|undefined} change @returns {SettingRef|null} */
export const settingOf = (id, named, change) => (id !== undefined && id !== null && id !== '' ? change(String(id)) ?? null : named);

/**
 * @param {{rules: import('../rules/registry.js').Registry, activity: import('./activity.js').Activity, router: *, access: import('./agentAccess.js').AgentAccess,
 *   change: (id: string) => SettingRef|undefined, gatewayOpened: (studio: string) => boolean}} o
 *   change: a recorded settings change; gatewayOpened: whether the gateway opened this Studio window (a test copy, or open_place)
 */
export function createDeviceSwitches({ rules, activity, router, access, change, gatewayOpened }) {
  /** @param {string} permission @param {string} device */
  const has = (permission, device) => rules.get(permission, { machine: device }) === true;
  /** @param {string} machine */
  const isPaired = (machine) => router.backends.has(machine) && machine !== router.hub();

  /** The switch a device lacks for a setting, or null. An agent a person gave the power Settings there needs none. @param {SettingRef|null} ref @param {string} device @param {*} agent */
  function lacksForSetting(ref, device, agent) {
    const needs = settingPermission(ref, device, (m) => m !== device && isPaired(m));
    if (!needs || has(needs, device) || has(ALL_SETTINGS, device)) return null;
    if (agent && ref && access.refusal(agent, 'settings', ref.scope === 'machine' ? String(ref.target ?? '') : null) === null) return null;
    return needs;
  }

  /** The switch this call needs and the device lacks, or null. @param {string} name @param {Record<string, *>} args @param {string} device @param {*} agent @returns {string|null} */
  function lacks(name, args, device, agent) {
    if (!Object.hasOwn(DEVICES_TOOL_PERMISSIONS, name)) return null;
    const permission = /** @type {Record<string, string>} */ (DEVICES_TOOL_PERMISSIONS)[name];
    if (permission === ALL_SETTINGS) {
      const machine = typeof args.machine === 'string' ? args.machine.trim() : '';
      const named = { rule: args.rule, scope: machine ? 'machine' : 'global', target: machine || undefined };
      return lacksForSetting(name === 'settings_revert' ? settingOf(args.change_id, named, change) : named, device, agent);
    }
    return has(permission, device) || free(name, args, device) ? null : permission;
  }

  /** Whether a call needs no switch because of what it is about, as on the device's own dashboard. @param {string} name @param {Record<string, *>} args @param {string} device */
  function free(name, args, device) {
    const studio = String(args.target_studio_id ?? '').trim();
    switch (name) {
      case 'machine_rename': return args.dry_run === true;
      case 'gateway_setup': return args.action !== 'turn_on_studio_mcp';
      case 'gateway_restart': return String(args.backend ?? '').trim() === device;
      case 'rojo_connect': return args.action === 'status';
      case 'close_studio': case 'close_place': case 'save_place': return studio.startsWith(`${device}:`) || gatewayOpened(studio);
      default: return false;
    }
  }

  return {
    /** Refuses an agent's call its device has no switch for, naming the switch. @param {string} name @param {Record<string, *>} args @param {{session?: string, agent?: *}} callCtx */
    check(name, args, callCtx) {
      const device = router.clients.deviceOf(callCtx.session);
      const permission = device ? lacks(name, args, device, callCtx.agent) : null;
      if (!permission) return;
      throw new RuleRefusal(activity.decide({ rule: permission, action: 'refuse', machine: device, summary: `Refused '${name}' from an agent on '${device}': the hub has '${rules.def(permission).title}' off for it`, detail: { device, tool: name } }));
    },
    /** The switch a caller's device lacks to change a setting, for settings_list and settings_get: on its own machine when the setting is a machine's. @param {{id: string, scopes: string[]}} rule @param {{session?: string, agent?: *}} [callCtx] @returns {string|null} */
    lacksFor(rule, callCtx) {
      const device = router.clients.deviceOf(callCtx?.session);
      return device ? lacksForSetting({ rule: rule.id, scope: rule.scopes.includes('machine') ? 'machine' : 'global', target: device }, device, callCtx?.agent) : null;
    },
  };
}

/** @typedef {ReturnType<typeof createDeviceSwitches>} DeviceSwitches */
