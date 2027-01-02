// @ts-check
// The registry holds every declared rule and answers "what is this rule's
// value here, and why". Values come in layers; the last layer that sets a
// value wins, and the answer always says which layer that was:
// (A permission of a machine whose person is known is that person's: usePeople.)
//   default (the rule's definition; on the hub machine its hubDefault, when it
//   has one) → preset → user (global) → machine → place
// Values nobody changes are not rules; they are constants in src/constants/.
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
 * @property {'default'|'hub default'|'preset'|'user'|'machine'|'place'|'person'} from  person: whoever uses the machine (usePeople)
 * @property {*} default        this machine's default: the hubDefault on the hub, else the rule's default
 * @property {boolean} changed  differs from that default
 */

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
    /** @type {() => string|null} the hub machine's id, for hubDefault (setHub) */
    this.hubId = () => null;
    /** @type {{has: (id: string, machine: string) => boolean|undefined, refusal: (id: string, machine: string) => string|null, off: (id: string, machine: string) => string|null}|null} who uses a machine, and what they may do (usePeople) */
    this.people = null;
    /** @type {Set<() => void>} told after the values change (useValues): what reads them may now differ */
    this.valueListeners = new Set();
    for (const r of rules) this.add(r);
  }

  /** Calls fn after each change of the values (useValues). @param {() => void} fn @returns {() => void} unsubscribe */
  onValues(fn) {
    this.valueListeners.add(fn);
    return () => { this.valueListeners.delete(fn); };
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

  /** Where the hub is (router.hub()), so a rule's hubDefault applies on it. @param {() => string|null} fn */
  setHub(fn) {
    this.hubId = fn;
  }

  /**
   * Permissions belong to people (src/core/people.js): a machine's is whatever the person who uses it has, and its own value
   * counts only while has() answers undefined. Asked here, so that no check of a permission can miss it.
   * @param {NonNullable<Registry['people']>} people
   */
  usePeople(people) {
    this.people = people;
  }

  /** Why a machine lacks a permission, for Activity: its person's, by name, or its own switch. @param {string} id @param {string} machine */
  offFor(id, machine) {
    return this.people?.off(id, machine) ?? `the hub has '${this.def(id).title}' off for it`;
  }

  /** @param {Record<string, *>} preset */
  usePreset(preset) {
    for (const [id, v] of Object.entries(preset)) this.#check(id, v, 'global');
    this.preset = { ...preset };
  }

  /** @param {Values} values */
  validateValues(values) {
    for (const [id, v] of Object.entries(values.global ?? {})) this.#check(id, v, 'global');
    for (const map of Object.values(values.machines ?? {})) for (const [id, v] of Object.entries(map)) this.#check(id, v, 'machine');
    for (const map of Object.values(values.places ?? {})) for (const [id, v] of Object.entries(map)) this.#check(id, v, 'place');
  }

  /** @param {Values} values */
  useValues(values) {
    this.validateValues(values);
    this.values = structuredClone(values);
    for (const fn of [...this.valueListeners]) { try { fn(); } catch { /* a listener's failure never fails the change */ } }
  }

  /**
   * The value in force, with where it came from.
   * @param {string} id @param {Context} [ctx] @returns {Effective}
   */
  effective(id, ctx = {}) {
    const r = this.def(id);
    this.reads.add(id);
    let hub = null;
    if (ctx.machine && Object.hasOwn(r, 'hubDefault')) { try { hub = this.hubId(); } catch { hub = null; } }
    const onHub = Boolean(hub) && ctx.machine === hub;
    const base = onHub ? r.hubDefault : r.default;
    /** @type {Effective['from']} */
    let from = onHub ? 'hub default' : 'default';
    let value = base;
    if (Object.hasOwn(this.preset, id)) { value = this.preset[id]; from = 'preset'; }
    const g = this.values.global;
    if (g && Object.hasOwn(g, id)) { value = g[id]; from = 'user'; }
    if (ctx.machine && r.scopes.includes('machine')) {
      const m = this.values.machines?.[ctx.machine];
      if (m && Object.hasOwn(m, id)) { value = m[id]; from = 'machine'; }
    }
    if (ctx.place && r.scopes.includes('place')) {
      const p = this.values.places?.[ctx.place];
      if (p && Object.hasOwn(p, id)) { value = p[id]; from = 'place'; }
    }
    const may = ctx.machine ? this.people?.has(id, ctx.machine) : undefined;
    if (may !== undefined) { value = may; from = 'person'; }
    return { value, from, default: base, changed: !sameValue(value, base) };
  }

  /** Shorthand for effective(id, ctx).value. @param {string} id @param {Context} [ctx] */
  get(id, ctx) {
    const r = this.def(id);
    this.reads.add(id);
    const may = ctx?.machine ? this.people?.has(id, ctx.machine) : undefined;
    if (may !== undefined) return may;
    if (ctx?.place && r.scopes.includes('place')) {
      const p = this.values.places?.[ctx.place];
      if (p && Object.hasOwn(p, id)) return p[id];
    }
    if (ctx?.machine && r.scopes.includes('machine')) {
      const m = this.values.machines?.[ctx.machine];
      if (m && Object.hasOwn(m, id)) return m[id];
    }
    const g = this.values.global;
    if (g && Object.hasOwn(g, id)) return g[id];
    if (Object.hasOwn(this.preset, id)) return this.preset[id];
    if (ctx?.machine && Object.hasOwn(r, 'hubDefault')) {
      let hub = null;
      try { hub = this.hubId(); } catch { hub = null; }
      if (hub && ctx.machine === hub) return r.hubDefault;
    }
    return r.default;
  }

  /** Every rule, in declaration order. */
  list() {
    return [...this.rules.values()];
  }

  /** @param {string} id @param {*} v @param {'global'|'machine'|'place'} scope */
  #check(id, v, scope) {
    const r = this.def(id);
    if (!r.scopes.includes(scope)) throw new Error(`rule ${id} can't be set per ${scope}`);
    const bad = checkValue(r.type, v);
    if (bad) throw new Error(`rule ${id}: ${JSON.stringify(v)} ${bad}`);
  }
}

/** @param {*} a @param {*} b */
function sameValue(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  return JSON.stringify(a) === JSON.stringify(b);
}
