// @ts-check
// Settings as one service: the dashboard's /api/settings routes and the
// settings_* MCP tools (src/features/settings/) read and change the rules the
// same way, so a value set by an agent is checked, stored, recorded in the
// history and applied exactly like one set on the dashboard.
//
// Agents may change ordinary settings only: a safety rail, a locked rule or
// one of SETTINGS_AGENTS_PROTECTED is always refused, with a line that sends
// the user to Settings (the user, 2026-12-07: never by an agent, no approval card).
import { RuleLocked } from '../rules/store.js';
import { fill } from './text.js';
import { SETTINGS_AGENTS_PROTECTED, SETTINGS_AGENTS_PROTECTED_TEXT, SETTINGS_AGENTS_SAFETY_RAIL_TEXT, SETTINGS_AGENTS_LOCKED_TEXT } from '../constants/tools.js';

/**
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('../rules/registry.js').Effective} Effective
 * @typedef {import('../rules/store.js').RuleStore} RuleStore
 * @typedef {import('../rules/store.js').Change} Change
 * @typedef {import('../rules/define.js').RuleDef} RuleDef
 * @typedef {import('./activity.js').Activity} Activity
 *
 * @typedef {object} SetInput
 * @property {string} rule
 * @property {'global'|'machine'|'place'} [scope]
 * @property {string} [target]   a machine or place id for a scoped value
 * @property {*} [value]
 * @property {boolean} [reset]   back to the layer below instead of a value
 * @property {boolean} [unlock]  the dashboard's warning dialog confirmed a locked rule
 * @property {string} by         'dashboard' or 'agent'
 * @property {string} [who]      for the record: the agent's client name and intent
 */

/** An error the API answers with its own status. @param {string} message @param {number} status */
const statusError = (message, status) => Object.assign(new Error(message), { status, plain: true });
const NOT_FOUND = 404; // not-a-rule: HTTP status
const FORBIDDEN = 403; // not-a-rule: HTTP status
const BAD_REQUEST = 400; // not-a-rule: HTTP status

/** @param {Effective} e */
export const shown = (e) => ({ value: e.value, from: e.from, changed: e.changed });

/**
 * @param {{rules: Registry, store: RuleStore, activity: Activity, machines: () => string[], onRulesChanged?: (() => void)|null}} o
 *   machines: the machine ids a machine value may name (the router's backends)
 */
export function createSettings({ rules, store, activity, machines, onRulesChanged = null }) {
  /** Every rule with its values. @param {string|null} [only] one machine's values, or every machine's */
  function list(only = null) {
    const machineIds = machines();
    const rulesOut = rules.list().map((def) => ({
      id: def.id, title: def.title, group: def.group, level: def.level ?? null, type: def.type, scopes: def.scopes, why: def.why,
      safetyRail: Boolean(def.safetyRail), lockedBy: def.lockedBy ?? null, applies: def.applies ?? null, appliesTo: def.appliesTo ?? [], default: def.default,
      ...(def.scopes.includes('global') ? { global: shown(rules.effective(def.id)) } : {}),
      ...(def.scopes.includes('machine') ? { machines: Object.fromEntries(machineIds.filter((m) => !only || m === only).map((m) => [m, shown(rules.effective(def.id, { machine: m }))])) } : {}),
    }));
    return { machines: machineIds, rules: rulesOut };
  }

  /** Why an agent may not change this rule, or null when it may. @param {RuleDef} def @returns {{text: string, reason: string}|null} */
  function agentRefusal(def) {
    const at = { title: def.title, rule: def.id };
    if (def.lockedBy) return { text: fill(SETTINGS_AGENTS_LOCKED_TEXT, at), reason: 'locked' };
    if (def.safetyRail) return { text: fill(SETTINGS_AGENTS_SAFETY_RAIL_TEXT, at), reason: 'safetyRail' };
    if (SETTINGS_AGENTS_PROTECTED.includes(def.id)) return { text: fill(SETTINGS_AGENTS_PROTECTED_TEXT, at), reason: 'protected' };
    return null;
  }

  /** The rule, or a not-found error that points at settings_list. @param {*} id @returns {RuleDef} */
  function defOf(id) {
    if (typeof id !== 'string' || !id) throw statusError('Name the setting (rule id, e.g. from settings_list).', BAD_REQUEST);
    try { return rules.def(id); } catch { throw statusError(`No setting '${id}'. settings_list names them all.`, NOT_FOUND); }
  }

  /** Refuses a machine value for a machine the gateway does not have. @param {string|undefined} scope @param {*} target */
  function checkTarget(scope, target) {
    if (scope !== 'machine') return;
    const known = machines();
    if (!known.includes(String(target))) throw statusError(`No machine '${target}'. Machines: ${known.join(', ') || 'none'}.`, NOT_FOUND);
  }

  /** The context a scoped value is read in. @param {Change} change */
  const ctxOf = (change) => (change.scope === 'machine' && change.target ? { machine: change.target } : change.scope === 'place' && change.target ? { place: change.target } : {});

  /**
   * Sets or resets one value: checked by the registry, stored, recorded and applied.
   * @param {SetInput} input @returns {{change: Change, effective: ReturnType<typeof shown>}}
   */
  function set({ rule, scope = 'global', target, value, reset = false, unlock = false, by, who }) {
    const def = defOf(rule);
    if (value === undefined && reset !== true) throw statusError('Give a value, or reset: true to go back to the layer below.', BAD_REQUEST);
    if (by === 'agent') {
      const no = agentRefusal(def);
      if (no) throw statusError(no.text, FORBIDDEN);
      unlock = false;
    }
    checkTarget(scope, target);
    const change = store.set({ rule, scope, ...(target ? { target: String(target) } : {}), value: reset === true ? undefined : value, by, unlock: unlock === true });
    const from = by === 'agent' ? `by an agent${who ? ` (${who})` : ''}` : 'from the dashboard';
    activity.event({ type: 'setting', message: `${rule}${change.target ? ` on ${change.target}` : ''} ${reset === true ? 'reset' : `set to ${JSON.stringify(value)}`} ${from}`, ...(scope === 'machine' && target ? { machine: String(target) } : {}) });
    onRulesChanged?.();
    return { change, effective: shown(rules.effective(rule, ctxOf(change))) };
  }

  /**
   * Undoes one recorded change ({id} from history()), or returns a value to
   * the layer below ({rule, scope?, target?}). Recorded as a decision naming the rule.
   * @param {{id?: *, rule?: string, scope?: 'global'|'machine'|'place', target?: string, unlock?: boolean, by: string, who?: string}} o
   */
  function revert({ id, rule, scope = 'global', target, unlock = false, by, who }) {
    /** @type {Change} */
    let change;
    const asAgent = by === 'agent';
    if (id !== undefined && id !== null && id !== '') {
      const old = store.change(String(id));
      if (!old) throw statusError(`No settings change ${id}.`, NOT_FOUND);
      if (asAgent) { const no = agentRefusal(defOf(old.rule)); if (no) throw statusError(no.text, FORBIDDEN); }
      change = store.revert(old, by, { unlock: !asAgent && unlock === true });
    } else if (typeof rule === 'string' && rule) {
      const def = defOf(rule);
      if (asAgent) { const no = agentRefusal(def); if (no) throw statusError(no.text, FORBIDDEN); }
      checkTarget(scope, target);
      change = store.set({ rule, scope, ...(target ? { target: String(target) } : {}), value: undefined, by, unlock: !asAgent && unlock === true });
    } else {
      throw statusError('Name the change to undo (id), or the rule to reset (rule).', BAD_REQUEST);
    }
    const machine = change.scope === 'machine' ? change.target : undefined;
    const def = rules.def(change.rule);
    const where = change.target ? ` on ${change.target}` : '';
    const back = change.to === undefined ? (change.scope === 'global' ? 'its default' : 'the value every machine has') : JSON.stringify(change.to);
    activity.decide({
      rule: change.rule, action: 'other', ...(machine ? { machine } : {}),
      summary: change.reverts ? `Undid a change to ${def.title}${where}: back to ${back}` : `Reset ${def.title}${where} to ${back}`,
      detail: { by, ...(who ? { who } : {}), ...(change.reverts ? { undid: change.reverts } : {}), ...(change.unlocked ? { unlocked: change.unlocked } : {}) },
    });
    onRulesChanged?.();
    return { change, effective: shown(rules.effective(change.rule, ctxOf(change))) };
  }

  return { list, set, revert, history: () => store.history(), agentRefusal, def: defOf };
}

/** @typedef {ReturnType<typeof createSettings>} Settings */

export { RuleLocked };
