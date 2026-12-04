// @ts-check
// Every automatic thing the gateway does on its own (hold, refuse, retry,
// close, approve...) is a Decision that names the rule behind it. Decisions
// go to the Activity feed, and the agent sees the same rule name in its
// answer, so nothing the gateway does goes unexplained.

/**
 * @typedef {object} DecisionInit
 * @property {string} rule          rule id; required, checked against the registry
 * @property {'hold'|'refuse'|'retry'|'close'|'approve'|'decline'|'restart'|'skip'|'other'} action
 * @property {string} summary       short plain sentence for Activity, e.g. "Held launch 12 s"
 * @property {string} [machine]
 * @property {string} [studio]
 * @property {string} [agentText]   what the agent is told; defaults to the rule's agentText
 * @property {Record<string, *>} [detail]
 */

export class Decision {
  /**
   * @param {import('./registry.js').Registry} registry
   * @param {DecisionInit} init
   */
  constructor(registry, init) {
    const def = registry.def(init.rule); // throws on an unknown rule: no anonymous decisions
    const eff = registry.effective(init.rule, { machine: init.machine });
    this.at = new Date().toISOString();
    this.rule = init.rule;
    this.ruleTitle = def.title;
    this.value = eff.value;
    this.valueFrom = eff.from;
    this.action = init.action;
    this.summary = init.summary;
    this.machine = init.machine;
    this.studio = init.studio;
    this.detail = init.detail;
    this.agentText = fill(init.agentText ?? def.agentText ?? init.summary, { ...init.detail, value: eff.value });
  }

  /** The line appended to an agent's tool result. */
  forAgent() {
    return `${this.agentText} (rule: ${this.ruleTitle})`;
  }
}

/** A refusal is a Decision thrown as an error, so tools can't refuse without a rule. */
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
