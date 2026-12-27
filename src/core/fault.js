// @ts-check
// Whose fault a failed call was, for History (TOOLS_FAULTS): none (it did not fail), yours (the calling agent's
// input or its own code), user (a setting or choice of the user's), gateway (the gateway, its links or its
// capacity), roblox (Studio, StudioMCP or Roblox's services). The failure gate counts gateway + roblox per tool.
//
// The place a failure starts says it best, so it is marked there (markFault): the router marks its own refusals,
// timeouts, broken links and Studio's own error answers; a feature may mark its results, or give `fault` in its
// structured answer (run_playtest does). A result nobody marked is classified by its text (TOOLS_FAULT_PATTERNS),
// else TOOLS_FAULT_DEFAULT.
import { textOf } from './text.js';
import { TOOLS_FAULTS, TOOLS_FAULT_BY_REASON, TOOLS_FAULT_DEFAULT, TOOLS_FAULT_PATTERNS, TOOLS_FAULT_RULE_REFUSAL } from '../constants/tools.js';

/** @typedef {'none'|'yours'|'user'|'gateway'|'roblox'} Fault */

const MARK = Symbol.for('agent-gateway.fault');
const PATTERNS = TOOLS_FAULT_PATTERNS.map(([fault, pattern]) => /** @type {[Fault, RegExp]} */ ([fault, new RegExp(pattern, 'i')]));

/** @param {*} f @returns {f is Fault} */
export const isFault = (f) => typeof f === 'string' && TOOLS_FAULTS.includes(f);

/**
 * Marks a result with whose fault it is (kept off the wire: a symbol, never serialized). An earlier mark stays.
 * @template T @param {T} result @param {Fault} fault @returns {T}
 */
export function markFault(result, fault) {
  if (result && typeof result === 'object' && !(/** @type {*} */ (result)[MARK])) {
    Object.defineProperty(result, MARK, { value: fault, enumerable: false, configurable: true, writable: true });
  }
  return result;
}

/** The mark on a result, or null. @param {*} result @returns {Fault|null} */
export const markedFault = (result) => (result && typeof result === 'object' && isFault(result[MARK]) ? result[MARK] : null);

/** A failure's fault from its text alone, or null when no pattern names one. @param {string} text @returns {Fault|null} */
export function faultFromText(text) {
  for (const [fault, re] of PATTERNS) if (re.test(text)) return fault;
  return null;
}

/**
 * A refusal's fault from what refused it: the one its detail gives (a rule that refuses for several reasons), else a
 * named reason (TOOLS_FAULT_BY_REASON), else a setting (the user's), else its text. @param {{rule?: string|null, constant?: string|null, detail?: Record<string, *>}|null|undefined} decision @param {string} text @returns {Fault}
 */
export function refusalFault(decision, text) {
  // A machine nobody has (machines.enabled's detail.known false) is a wrong name, not a machine the user turned off.
  if (decision?.detail?.known === false) return 'yours';
  if (isFault(decision?.detail?.fault)) return decision.detail.fault;
  const reason = decision?.constant ?? decision?.rule ?? null;
  const named = reason ? /** @type {Record<string, Fault>} */ (TOOLS_FAULT_BY_REASON)[reason] : undefined;
  if (named) return named;
  if (decision?.rule) return /** @type {Fault} */ (TOOLS_FAULT_RULE_REFUSAL);
  return faultFromText(text) ?? /** @type {Fault} */ (TOOLS_FAULT_DEFAULT);
}

/**
 * Whose fault a call's result is: none when it did not fail; else its mark, its structured `fault`, its text, or
 * TOOLS_FAULT_DEFAULT. @param {*} result @returns {Fault}
 */
export function faultOf(result) {
  if (!result?.isError) return 'none';
  const marked = markedFault(result);
  if (marked) return marked;
  const given = result.structuredContent?.fault;
  if (isFault(given) && given !== 'none') return given;
  return faultFromText(textOf(result)) ?? /** @type {Fault} */ (TOOLS_FAULT_DEFAULT);
}
