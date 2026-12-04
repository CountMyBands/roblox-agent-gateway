// @ts-check
// The registry holds every declared rule and answers "what is this rule's
// value here, and why". Values come in layers; the last layer that sets a
// value wins, and the answer always says which layer that was:
//   default (the rule's definition) → preset → user (global) → machine → place
// A fixed rule (RuleDef.fixed) has only its default: no layer may set it.
import { checkValue } from './define.js';

/** @typedef {import('./define.js').RuleDef} RuleDef */
/**
 * @typedef {object} Context
 * @property {string} [machine]
 * @property {string} [place]   place id as a string
 *
 * @typedef {object} Values  the user's saved values (see store.js)
 * @property {Record<string, *>} [global]
 * @property {Record<string, Record<string, *>>} [machines]  machine → ruleId → value
 * @property {Record<string, Record<string, *>>} [places]    place → ruleId → value
 *
 * @typedef {object} Effective
 * @property {*} value
 * @property {'default'|'preset'|'user'|'machine'|'place'} from
 * @property {*} default
 * @property {boolean} changed  differs from the default
 */

/** A value given for a fixed rule (RuleDef.fixed). Names the rule and its one value. */
export class RuleFixed extends Error {
  /** @param {Readonly<RuleDef>} def */
  constructor(def) {
    super(`${def.title} (${def.id}) is a fixed value (${JSON.stringify(def.default)}): it is the same everywhere and can't be changed.`);
    this.name = 'RuleFixed';
    this.rule = def.id;
  }
}

export class Registry {
  /** @param {Iterable<Readonly<RuleDef>>} [rules] */
  constructor(rules = []) {
    /** @type {Map<string, Readonly<RuleDef>>} */
    this.rules = new Map();
    /** @type {Record<string, *>} */
    this.preset = {};
    /** @type {Values} */
    this.values = {};
    /** @type {Set<string>} ids read at least once, for the coverage check */
    this.reads = new Set();
    for (const r of rules) this.add(r);
  }

  /** @param {Readonly<RuleDef>} rule */
  add(rule) {
    if (this.rules.has(rule.id)) throw new Error(`rule ${rule.id} is declared twice`);
    this.rules.set(rule.id, rule);
    return this;
  }

  /** @param {string} id */
  def(id) {
    const r = this.rules.get(id);
    if (!r) throw new Error(`unknown rule ${id}: every rule must be declared in src/rules/catalog`);
    return r;
  }

  /** @param {Record<string, *>} preset */
  usePreset(preset) {
    for (const [id, v] of Object.entries(preset)) this.#check(id, v, 'global');
    this.preset = { ...preset };
  }

  /** @param {Values} values */
  useValues(values) {
    for (const [id, v] of Object.entries(values.global ?? {})) this.#check(id, v, 'global');
    for (const map of Object.values(values.machines ?? {})) for (const [id, v] of Object.entries(map)) this.#check(id, v, 'machine');
    for (const map of Object.values(values.places ?? {})) for (const [id, v] of Object.entries(map)) this.#check(id, v, 'place');
    this.values = structuredClone(values);
  }

  /**
   * The value in force, with where it came from.
   * @param {string} id @param {Context} [ctx] @returns {Effective}
   */
  effective(id, ctx = {}) {
    const r = this.def(id);
    this.reads.add(id);
    if (r.fixed) return { value: r.default, from: 'default', default: r.default, changed: false };
    /** @type {Effective['from']} */
    let from = 'default';
    let value = r.default;
    if (Object.hasOwn(this.preset, id)) { value = this.preset[id]; from = 'preset'; }
    if (Object.hasOwn(this.values.global ?? {}, id)) { value = this.values.global?.[id]; from = 'user'; }
    if (ctx.machine && r.scopes.includes('machine')) {
      const m = this.values.machines?.[ctx.machine];
      if (m && Object.hasOwn(m, id)) { value = m[id]; from = 'machine'; }
    }
    if (ctx.place && r.scopes.includes('place')) {
      const p = this.values.places?.[ctx.place];
      if (p && Object.hasOwn(p, id)) { value = p[id]; from = 'place'; }
    }
    return { value, from, default: r.default, changed: !sameValue(value, r.default) };
  }

  /** Shorthand for effective(id, ctx).value. @param {string} id @param {Context} [ctx] */
  get(id, ctx) {
    return this.effective(id, ctx).value;
  }

  /** Every rule, in declaration order. */
  list() {
    return [...this.rules.values()];
  }

  /** @param {string} id @param {*} v @param {'global'|'machine'|'place'} scope */
  #check(id, v, scope) {
    const r = this.def(id);
    if (r.fixed) throw new RuleFixed(r);
    if (!r.scopes.includes(scope)) throw new Error(`rule ${id} can't be set per ${scope}`);
    const bad = checkValue(r.type, v);
    if (bad) throw new Error(`rule ${id}: ${JSON.stringify(v)} ${bad}`);
  }
}

/** @param {*} a @param {*} b */
function sameValue(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
