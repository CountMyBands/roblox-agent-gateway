// @ts-check
// Every automatic thing the gateway does on its own (hold, refuse, retry,
// close, approve...) is a Decision that names its reason. Decisions go to the
// Activity feed, and the agent sees the same reason in its answer, so nothing
// the gateway does goes unexplained.
//
// The reason is the editable rule that governs the action ({rule}). When no
// setting governs it, because the value behind it is fixed in code, it names
// that constant instead ({constant: 'area.NAME'}, from src/constants/). One of
// the two is required: there are no anonymous decisions.
import { constant } from '../constants/index.js';

/**
 * @typedef {object} DecisionInit
 * @property {string} [rule]        rule id, checked against the registry
 * @property {string} [constant]    'area.NAME' of a constant in src/constants/, when no editable rule governs the action
 * @property {'hold'|'refuse'|'retry'|'close'|'approve'|'decline'|'restart'|'skip'|'other'} action
 * @property {string} summary       short plain sentence for Activity, e.g. "Held launch 12 s"
 * @property {string} [machine]
 * @property {string} [studio]
 * @property {string} [agentText]   what the agent is told; defaults to the rule's agentText (or the constant's NAME_TEXT)
 * @property {Record<string, *>} [detail]
 */

export class Decision {
  /**
   * @param {import('./registry.js').Registry} registry
   * @param {DecisionInit} init
   */
  constructor(registry, init) {
    if (init.rule && init.constant) throw new Error(`a Decision names one reason: rule ${init.rule} or constant ${init.constant}, not both`);
    this.at = new Date().toISOString();
    /** @type {string|undefined} what the rule or constant tells agents by default */
    let text;
    if (init.constant) {
      const c = constant(init.constant); // throws on an unknown constant: no anonymous decisions
      this.constant = c.ref;
      this.value = c.value;
      this.valueFrom = 'constant';
      text = c.text;
    } else {
      if (!init.rule) throw new Error(`Decision "${init.summary}" names no rule or constant: no anonymous decisions`);
      const def = registry.def(init.rule); // throws on an unknown rule: no anonymous decisions
      const eff = registry.effective(init.rule, { machine: init.machine });
      this.rule = init.rule;
      this.ruleTitle = def.title;
      this.value = eff.value;
      this.valueFrom = eff.from;
      text = def.agentText;
      // Off for the person who uses that machine: said of them, whoever asked.
      const person = init.machine ? registry.people?.refusal(init.rule, init.machine) : null;
      if (person && init.action === 'refuse') init = { ...init, agentText: person };
    }
    this.action = init.action;
    this.summary = init.summary;
    this.machine = init.machine;
    this.studio = init.studio;
    this.detail = init.detail;
    this.agentText = fill(init.agentText ?? text ?? init.summary, { ...init.detail, value: this.value });
  }

  /** The line appended to an agent's tool result. */
  forAgent() {
    return this.rule ? `${this.agentText} (rule: ${this.ruleTitle})` : `${this.agentText} (fixed in code: ${this.constant})`;
  }
}

/** A refusal is a Decision thrown as an error, so tools can't refuse without a reason. */
export class RuleRefusal extends Error {
  /** @param {Decision} decision */
  constructor(decision) {
    super(decision.forAgent());
    this.name = 'RuleRefusal';
    this.decision = decision;
  }
}

/** @param {string} text @param {Record<string, *>} vars */
function fill(text, vars) {
  return text.replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k])));
}
