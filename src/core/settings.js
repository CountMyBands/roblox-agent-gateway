// @ts-check
// Settings as one service: the dashboard's /api/settings routes and the
// settings_* MCP tools (src/features/settings/) read and change the rules the
// same way, so a value set by an agent is checked, stored, recorded in the
// history and applied exactly like one set on the dashboard.
//
// Agents may change ordinary settings only: a safety rail or a locked rule
// is refused, with a line that sends the user to Settings (the user,
// 2026-12-07: never by an agent, no approval card). Which rules are rails is
// the catalog's safetyRail flag, so Settings shows the same shield. Since
// 2026-12-31 an agent a person gave the power Settings (agentAccess.js) may
// change the rails too, except TOOLS_ACCESS_SETTINGS_NEVER.
import { isDeepStrictEqual } from 'node:util';
import { RuleLocked } from '../rules/store.js';
import { fill } from './text.js';
import { SETTINGS_AGENTS_NEVER_TEXT, SETTINGS_AGENTS_SAFETY_RAIL_TEXT, SETTINGS_AGENTS_LOCKED_TEXT, SETTINGS_CHANGED_SINCE_TEXT, TOOLS_ACCESS_SETTINGS_NEVER } from '../constants/tools.js';
import { MACHINES_ID_TAKEN_TEXT } from '../constants/machines.js';
import { SCREENING_PROMPT_DEFAULT } from '../constants/screening.js';
import { checkPromptFile } from '../features/uploads/screening.js';
import { idFromName } from '../machines/machineId.js';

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
 * @property {import('./router.js').CallCtx['agent']} [agent]  by 'agent': whom its key names (agentAccess.js)
 */

/** An error the API answers with its own status. @param {string} message @param {number} status */
const statusError = (message, status) => Object.assign(new Error(message), { status, plain: true });
const NOT_FOUND = 404; // not-a-rule: HTTP status
const FORBIDDEN = 403; // not-a-rule: HTTP status
const BAD_REQUEST = 400; // not-a-rule: HTTP status
const CONFLICT = 409; // not-a-rule: HTTP status
/** The rules a machine's id comes from (MACHINES_ID_FROM_NAME). */
const ID_RULES = ['machines.label', 'machines.id'];

/** @param {Effective} e */
export const shown = (e) => ({ value: e.value, from: e.from, changed: e.changed });

/**
 * @param {{rules: Registry, store: RuleStore, activity: Activity, machines: () => string[], onRulesChanged?: (() => void)|null,
 *   registry?: () => *, access?: Pick<import('./agentAccess.js').AgentAccess, 'refusal'|'note'>|null, machineOf?: (id: string) => *, osOf?: (id: string) => (string|null)}} o
 *   machines: the machine ids a machine value may name (the router's backends)
 *   registry: the machines registry (nextIdOf, previewId), for each machine's id after the next start and its clash check
 *   machineOf: a machine's entry (its former ids)
 *   access: the agents with powers of their own: one with Settings may change a safety rail
 *   osOf: a machine's OS ('windows', 'mac' or null), so Settings shows a Mac-only setting only on Macs
 */
export function createSettings({ rules, store, activity, machines, onRulesChanged = null, registry = () => null, machineOf = () => null, osOf = () => null, access = null }) {
  /** Every rule with its values. @param {string|null} [only] one machine's values, or every machine's */
  function list(only = null) {
    const machineIds = machines();
    const rulesOut = rules.list().map((def) => ({
      id: def.id, title: def.title, group: def.group, level: def.level ?? null, type: def.type, scopes: def.scopes, why: def.why,
      safetyRail: Boolean(def.safetyRail), lockedBy: def.lockedBy ?? null, applies: def.applies ?? null, appliesTo: def.appliesTo ?? [], default: def.default, hubDefault: def.hubDefault ?? null,
      ...(def.scopes.includes('global') ? { global: shown(rules.effective(def.id)) } : {}),
      ...(def.scopes.includes('machine') ? { machines: Object.fromEntries(machineIds.filter((m) => !only || m === only).map((m) => [m, shown(rules.effective(def.id, { machine: m }))])) } : {}),
    }));
    // Each machine's id after the next start, for the name field's live id
    // (MACHINES_ID_FROM_NAME) and its clash check (MACHINES_ID_UNIQUE).
    const reg = registry();
    const ids = Object.fromEntries(machineIds.map((m) => [m, { next: reg?.nextIdOf?.(m) ?? m }]));
    const os = Object.fromEntries(machineIds.map((m) => [m, osOf(m) ?? null]));
    return { machines: machineIds, rules: rulesOut, ids, os };
  }

  /**
   * A machine's name or id: refused when the id it gives is another machine's, or not an id
   * (MACHINES_ID_UNIQUE); a typed id is kept as an id ("Mac Book" → mac_book). Returns the value to store.
   * @param {string} rule @param {string|undefined} scope @param {*} target @param {*} value @param {boolean} reset
   */
  function checkId(rule, scope, target, value, reset) {
    if (!ID_RULES.includes(rule) || scope !== 'machine' || !target) return value;
    const given = reset ? '' : String(value ?? '');
    if (rule === 'machines.id' && given.trim() && !idFromName(given)) throw statusError(`'${given}' can't be a machine id: use letters and digits.`, BAD_REQUEST);
    const reg = registry();
    if (reg?.previewId) {
      const p = reg.previewId(String(target), rule === 'machines.label' ? { label: given } : { id: idFromName(given) });
      if (p.taken) throw Object.assign(statusError(fill(MACHINES_ID_TAKEN_TEXT, { name: given, id: p.nextId, other: p.taken }), CONFLICT), { reason: 'machines.MACHINES_ID_UNIQUE' });
    }
    return rule === 'machines.id' && typeof value === 'string' ? idFromName(value) || undefined : value;
  }

  /** Whether no agent ever changes it, whatever it was given. @param {RuleDef} def */
  const never = (def) => TOOLS_ACCESS_SETTINGS_NEVER.some((start) => def.id.startsWith(start));

  /**
   * Why an agent may not change this rule, or null when it may.
   * @param {RuleDef} def @param {SetInput['agent']} [agent] whom its key names @param {string|null} [machine] the machine the value is for (null: every machine)
   * @returns {{text: string, reason: string}|null}
   */
  function agentRefusal(def, agent, machine = null) {
    const at = { title: def.title, rule: def.id };
    if (def.lockedBy) return { text: fill(SETTINGS_AGENTS_LOCKED_TEXT, at), reason: 'locked' };
    if (!def.safetyRail) return null;
    if (never(def)) return { text: fill(agent ? SETTINGS_AGENTS_NEVER_TEXT : SETTINGS_AGENTS_SAFETY_RAIL_TEXT, at), reason: 'safetyRail' };
    if (!agent || !access) return { text: fill(SETTINGS_AGENTS_SAFETY_RAIL_TEXT, at), reason: 'safetyRail' };
    const no = access.refusal(agent, 'settings', machine);
    return no ? { text: no, reason: 'safetyRail' } : null;
  }

  /** Writes a change of an agent with a key into the access log. @param {SetInput['agent']} agent @param {Change} change @param {string} what @param {string|undefined} why */
  function noteAgent(agent, change, what, why) {
    if (!access || !agent || 'unknown' in agent) return;
    access.note(agent, { power: 'settings', machine: change.scope === 'machine' ? change.target ?? null : null, what, ...(why ? { why } : {}), ok: true });
  }

  /** The rule, or a not-found error that points at settings_list. @param {*} id @returns {RuleDef} */
  function defOf(id) {
    if (typeof id !== 'string' || !id) throw statusError('Name the setting in rule, e.g. {"rule": "playtests.order"}. settings_list has every id.', BAD_REQUEST);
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
   * screening.promptFile: requires a selected, readable, non-empty prompt file ('default' or a full path).
   * Returns the trimmed value to store, or throws BAD_REQUEST when missing/unreadable/empty.
   * @param {string} rule @param {*} value @param {boolean} reset
   */
  function checkPrompt(rule, value, reset) {
    if (rule !== 'screening.promptFile') return value;
    const candidate = reset ? SCREENING_PROMPT_DEFAULT : (typeof value === 'string' ? value.trim() : value);
    if (typeof candidate !== 'string') return candidate; // let store.set report the type error
    const checked = checkPromptFile(candidate);
    if (!checked.ok) throw statusError(checked.error, BAD_REQUEST);
    return reset ? undefined : candidate;
  }

  /**
   * Sets or resets one value: checked by the registry, stored, recorded and applied.
   * @param {SetInput} input @returns {{change: Change, effective: ReturnType<typeof shown>}}
   */
  function set({ rule, scope = 'global', target, value, reset = false, unlock = false, by, who, agent }) {
    const def = defOf(rule);
    if (value === undefined && reset !== true) throw statusError('Give a value, or reset: true to go back to the layer below.', BAD_REQUEST);
    if (by === 'agent') {
      const no = agentRefusal(def, agent, scope === 'machine' && target ? String(target) : null);
      if (no) throw statusError(no.text, FORBIDDEN);
      unlock = false;
    }
    checkTarget(scope, target);
    const kept = checkPrompt(rule, checkId(rule, scope, target, value, reset === true), reset === true);
    const change = store.set({ rule, scope, ...(target ? { target: String(target) } : {}), value: reset === true ? undefined : kept, by, unlock: unlock === true });
    noteAgent(agent, change, `${def.title}: ${reset === true ? 'reset' : JSON.stringify(value)}`, who);
    const from = by === 'agent' ? `by ${agent && !('unknown' in agent) ? agent.name : 'an agent'}${who ? ` (${who})` : ''}` : `from the dashboard${who ? ` (${who})` : ''}`;
    activity.event({ type: 'setting', message: `${rule}${change.target ? ` on ${change.target}` : ''} ${reset === true ? 'reset' : `set to ${JSON.stringify(value)}`} ${from}`, ...(scope === 'machine' && target ? { machine: String(target) } : {}) });
    onRulesChanged?.();
    return { change, effective: shown(rules.effective(rule, ctxOf(change))) };
  }

  /**
   * Undoes one recorded change ({id} from history()), or returns a value to
   * the layer below ({rule, scope?, target?}). Recorded as a decision naming the rule. A change whose value is no
   * longer the one stored is not undone: someone changed the setting since.
   * @param {{id?: *, rule?: string, scope?: 'global'|'machine'|'place', target?: string, unlock?: boolean, by: string, who?: string, agent?: SetInput['agent']}} o
   */
  function revert({ id, rule, scope = 'global', target, unlock = false, by, who, agent }) {
    /** @type {Change} */
    let change;
    const asAgent = by === 'agent';
    if (id !== undefined && id !== null && id !== '') {
      const old = store.change(String(id));
      if (!old) throw statusError(`No settings change ${id}.`, NOT_FOUND);
      if (asAgent) { const no = agentRefusal(defOf(old.rule), agent, old.scope === 'machine' ? old.target ?? null : null); if (no) throw statusError(no.text, FORBIDDEN); }
      if (!isDeepStrictEqual(store.stored(old), old.to)) throw statusError(fill(SETTINGS_CHANGED_SINCE_TEXT, { title: defOf(old.rule).title }), CONFLICT);
      checkPrompt(old.rule, old.from, old.from === undefined);
      change = store.revert(old, by, { unlock: !asAgent && unlock === true });
    } else if (typeof rule === 'string' && rule) {
      const def = defOf(rule);
      if (asAgent) { const no = agentRefusal(def, agent, scope === 'machine' && target ? String(target) : null); if (no) throw statusError(no.text, FORBIDDEN); }
      checkTarget(scope, target);
      checkPrompt(rule, undefined, true);
      change = store.set({ rule, scope, ...(target ? { target: String(target) } : {}), value: undefined, by, unlock: !asAgent && unlock === true });
    } else {
      throw statusError('Name the change to undo (id), or the rule to reset (rule).', BAD_REQUEST);
    }
    const machine = change.scope === 'machine' ? change.target : undefined;
    const def = rules.def(change.rule);
    const where = change.target ? ` on ${change.target}` : '';
    const back = change.to === undefined ? (change.scope === 'global' ? 'its default' : 'the value every machine has') : JSON.stringify(change.to);
    noteAgent(agent, change, `${def.title}: back to ${back}`, who);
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
