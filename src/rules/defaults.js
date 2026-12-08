// @ts-check
// A rule's default where no registry with the person's values exists: on a
// paired machine, before its hub has said otherwise (the device port a typed
// hub address gets, the port its agents' endpoint takes).
import { GROUPS } from './catalog/index.js';

/** @type {Map<string, Readonly<import('./define.js').RuleDef>>} */
const byId = new Map(Object.values(GROUPS).flat().map((r) => [r.id, r]));

/**
 * The catalog default of a rule. Throws on an unknown rule.
 * @param {string} id @returns {*}
 */
export function ruleDefault(id) {
  const rule = byId.get(id);
  if (!rule) throw new Error(`no rule '${id}'`);
  return rule.default;
}
