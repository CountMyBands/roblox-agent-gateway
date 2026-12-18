// @ts-check
// Rule definitions. Every setting a person can change (a number, a switch, a
// routing choice, a refusal, a sentence sent to agents) is declared here as a
// rule with a default, a reason and a type, so the dashboard can show it and
// the user can change it. Values nobody changes are documented constants in
// src/constants/ instead. See the rebuild plan §3.1.
import { DEVICES_ROUTE_ADDRESS_PATTERN, DEVICES_ROUTE_FOUND, DEVICES_ROUTE_NAME_PATTERN } from '../constants/devices.js';

const MAX_TCP_PORT = 65535; // not-a-rule: the largest TCP port

/**
 * @typedef {'global'|'machine'|'place'} Scope
 * @typedef {'immediately'|'next-launch'|'machine-reconnect'|'app-restart'} Applies
 * @typedef {'essential'|'advanced'|'platform'} Level
 * @typedef {'enforced'|'advised'} Enforcement
 *
 * @typedef {object} RuleType
 * @property {'number'|'duration'|'switch'|'choice'|'machines'|'text'|'list'} kind
 * @property {string} [unit]        display unit for numbers/durations ('ms', 's', 'min', 'h', 'days', 'MB', ...)
 * @property {number} [min]
 * @property {number} [max]
 * @property {boolean} [nullable]   null means "no limit" / "off"
 * @property {string[]} [options]   for 'choice'
 * @property {'string'|'number'|'folder'} [item] for 'list' ('folder': a full path, from a drive, / or ~)
 * @property {string} [pattern]     for 'text': a regular expression every non-empty value must match
 * @property {string} [patternText] for 'text': what a value that doesn't match is told
 * @property {boolean} [required]   for 'text': refuses an empty or whitespace-only value
 * @property {string} [requiredText] for 'text': what an empty required value is told
 *
 * @typedef {object} RuleDef
 * @property {string} id            dotted key, e.g. 'studio.launch.gapMs'
 * @property {string} title         short label shown in the dashboard
 * @property {string} group         Rules page group id
 * @property {RuleType} type
 * @property {*} default            today's behaviour (decision 2026-12-04: defaults never change behaviour)
 * @property {*} [hubDefault]       a machine-scoped rule's default on the hub machine (router.hub()) instead of default; any
 *                                  stored value still wins (the user 2026-12-07: the hub takes one playtest by default)
 * @property {Scope[]} scopes       where the value may be set, as given ('global' when none are): ['machine'] for a
 *                                  setting that only exists on each machine's page (a machine's name), ['global', 'machine'] for one
 *                                  with a value everywhere that a machine may override (the launch gap)
 * @property {string} why           one line: why the rule exists
 * @property {boolean} [safetyRail] protects the account, machines or games
 * @property {{date?: string, ref?: string}} [learnedFrom] incident or commit it came from
 * @property {Applies} [applies]
 * @property {Level} [level]
 * @property {Enforcement} [enforcement] enforced by the gateway, or only told to agents
 * @property {string} [agentText]   what agents are told when this rule acts; {placeholders} filled at runtime
 * @property {string[]} [appliesTo] tools or views it affects, for the inspector's "Applies to"
 * @property {string} [v2]          where it lived in v2 (file:line or config key), for the import and the audit
 * @property {boolean} [setupSpecific] the default is the user's own setup; must get a neutral default before strangers install
 * @property {string} [lockedBy]    'area.NAME' of a true constant (src/constants/): the store refuses changes to this rule unless the caller passes unlock (the dashboard's warning dialog does, e.g. Change hub…)
 *
 * Only settings a person can change are rules. A value nobody tunes (an
 * internal constant, platform fact or protocol detail) is not a rule: it is a
 * documented constant in src/constants/<area>.js, and defineRule refuses a
 * `fixed` field (the user, 2026-12-04: "If you can't change the settings, we
 * shouldn't show them"). A release that turns a rule into a constant must
 * migrate stored values away (store.js).
 */

const ID = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/;
const CONSTANT_REF = /^[a-z][a-zA-Z0-9]*\.[A-Z][A-Z0-9_]*$/;
const SCOPES = new Set(['global', 'machine', 'place']);
const KINDS = new Set(['number', 'duration', 'switch', 'choice', 'machines', 'text', 'list']);

/** Type helpers, so catalog entries read like the dashboard shows them. */
export const t = {
  /** @param {string} unit @param {{min?: number, max?: number, nullable?: boolean}} [o] @returns {RuleType} */
  duration: (unit, o = {}) => ({ kind: 'duration', unit, ...o }),
  /** @param {{unit?: string, min?: number, max?: number, nullable?: boolean}} [o] @returns {RuleType} */
  number: (o = {}) => ({ kind: 'number', ...o }),
  /** @returns {RuleType} */
  switch: () => ({ kind: 'switch' }),
  /** @param {string[]} options @returns {RuleType} */
  choice: (options) => ({ kind: 'choice', options }),
  /** @returns {RuleType} a set of machine names */
  machines: () => ({ kind: 'machines' }),
  /**
   * Free text. `suggest` offers a dropdown of likely values next to the box,
   * chosen by another rule's value (e.g. models by engine); typing still works.
   * `required` refuses an empty value, saying `requiredText`.
   * `pattern` (a regular expression) refuses any non-empty value that does not match, saying `patternText`.
   * @param {{suggest?: {by: string, values: Record<string, readonly string[]>, defaults?: Record<string, string>}, required?: boolean, requiredText?: string, pattern?: string, patternText?: string}} [o] @returns {RuleType}
   */
  text: (o = {}) => ({
    kind: 'text',
    ...(o.suggest ? { suggest: o.suggest } : {}),
    ...(o.required ? { required: true, ...(o.requiredText ? { requiredText: o.requiredText } : {}) } : {}),
    ...(o.pattern ? { pattern: o.pattern, patternText: o.patternText ?? `must match ${o.pattern}` } : {}),
  }),
  /** @param {'string'|'number'|'folder'|'route'|'placeId'} [item] route: 'lan', 'tailscale' or a hub address (routeEntryOf); placeId: a published place's id, digits only, as text @returns {RuleType} */
  list: (item = 'string') => ({ kind: 'list', item }),
};

/**
 * One entry of a paired machine's route list (devices.routes): a route the hub finds by itself ('lan', 'tailscale'),
 * or a hub address added by hand (host, host:port, or ws(s)/http(s)://host[:port]), which the app dials as given.
 * Written as a string ('lan', or the address) or as the Settings list writes it: {kind: 'lan'|'tailscale'} or
 * {kind: 'manual', name?, address}. Null when it is neither. id: what names it in the list (the kind, or the address,
 * trimmed); name: a hand-added route's own name, when it has one.
 * @param {*} x @returns {{id: string, kind: string, name?: string, host?: string, port?: number|null, secure?: boolean}|null}
 */
export function routeEntryOf(x) {
  if (x && typeof x === 'object' && !Array.isArray(x)) {
    if (DEVICES_ROUTE_FOUND.includes(x.kind)) return Object.keys(x).every((k) => k === 'kind') ? { id: x.kind, kind: x.kind } : null;
    if (x.kind !== 'manual' || Object.keys(x).some((k) => !['kind', 'name', 'address'].includes(k))) return null;
    const name = typeof x.name === 'string' ? x.name.trim() : '';
    if (x.name !== undefined && (typeof x.name !== 'string' || !new RegExp(DEVICES_ROUTE_NAME_PATTERN).test(name))) return null;
    const e = routeEntryOf(x.address);
    return e && e.kind === 'manual' ? { ...e, ...(name ? { name } : {}) } : null;
  }
  const s = typeof x === 'string' ? x.trim() : '';
  if (!s) return null;
  if (DEVICES_ROUTE_FOUND.includes(s)) return { id: s, kind: s };
  const m = new RegExp(DEVICES_ROUTE_ADDRESS_PATTERN, 'i').exec(s);
  if (!m?.groups) return null;
  const port = m.groups.port ? Number(m.groups.port) : null;
  if (port !== null && !(port > 0 && port <= MAX_TCP_PORT)) return null;
  return { id: s, kind: 'manual', host: m.groups.host, port, secure: /^(wss|https)$/i.test(m.groups.scheme ?? '') };
}

/**
 * Checks a value against a rule type. Returns an error string, or null if valid.
 * @param {RuleType} type @param {*} v @returns {string|null}
 */
export function checkValue(type, v) {
  if (v === null) return type.nullable ? null : 'may not be empty';
  switch (type.kind) {
    case 'number':
    case 'duration':
      if (typeof v !== 'number' || !Number.isFinite(v)) return 'must be a number';
      if (type.min !== undefined && v < type.min) return `must be at least ${type.min}`;
      if (type.max !== undefined && v > type.max) return `must be at most ${type.max}`;
      return null;
    case 'switch':
      return typeof v === 'boolean' ? null : 'must be on or off';
    case 'choice':
      return type.options?.includes(v) ? null : `must be one of: ${type.options?.join(', ')}`;
    case 'machines':
      return Array.isArray(v) && v.every((m) => typeof m === 'string') ? null : 'must be a list of machine names';
    case 'text':
      if (typeof v !== 'string') return 'must be text';
      if (type.required && !v.trim()) return type.requiredText ?? 'may not be empty';
      return type.pattern && v.trim() && !new RegExp(type.pattern).test(v.trim()) ? (type.patternText ?? `must match ${type.pattern}`) : null;
    case 'list':
      if (type.item === 'folder') return Array.isArray(v) && v.every(isFullPath) ? null : "must be full folder paths, from a drive, / or ~ (a relative one would follow the gateway's working folder)";
      if (type.item === 'placeId') return Array.isArray(v) && v.every((x) => typeof x === 'string' && /^[1-9]\d*$/.test(x)) ? null : "must be place ids: the digits in a place's roblox.com/games/<id> link";
      if (type.item === 'route') {
        if (!Array.isArray(v) || !v.every((x) => routeEntryOf(x))) return "must be routes: 'lan', 'tailscale', or a hub address such as hub.example.com:4760 (with a short name, if any)";
        return new Set(v.map((x) => routeEntryOf(x)?.id)).size === v.length ? null : 'must name each route once';
      }
      return Array.isArray(v) && v.every((x) => typeof x === (type.item ?? 'string')) ? null : `must be a list of ${type.item ?? 'string'}s`;
    default:
      return 'unknown rule type';
  }
}

/**
 * A full path on any hub OS: a drive (C:\\ or C:/), a leading / or \\, or ~ for home. Relative paths
 * are refused because they would resolve against the gateway's working folder (QA 2026-12-06).
 * @param {*} x @returns {boolean}
 */
export const isFullPath = (x) => typeof x === 'string' && /^(~(?:[\\/]|$)|[\\/]|[A-Za-z]:[\\/])/.test(x.trim());

/**
 * Declares a rule. Throws if the definition is incomplete: a rule without a
 * reason is exactly the hidden rule this rebuild exists to remove.
 * @param {RuleDef} def @returns {Readonly<RuleDef>}
 */
export function defineRule(def) {
  const where = `rule ${def?.id ?? '(no id)'}`;
  if (!def || typeof def.id !== 'string' || !ID.test(def.id)) throw new Error(`${where}: id must be dotted camelCase, e.g. studio.launch.gapMs`);
  if (!def.title) throw new Error(`${where}: needs a title`);
  if (!def.group) throw new Error(`${where}: needs a group`);
  if (!def.why || def.why.length < 8) throw new Error(`${where}: needs a one-line why`);
  if (!def.type || !KINDS.has(def.type.kind)) throw new Error(`${where}: unknown type`);
  const scopes = def.scopes?.length ? def.scopes : ['global'];
  for (const s of scopes) if (!SCOPES.has(s)) throw new Error(`${where}: unknown scope ${s}`);
  if (def.lockedBy !== undefined && (typeof def.lockedBy !== 'string' || !CONSTANT_REF.test(def.lockedBy))) throw new Error(`${where}: lockedBy must name a constant as 'area.NAME' (a lock is fixed in code, not a setting)`);
  if ('fixed' in def) throw new Error(`${where}: a value nobody can change is not a rule; make it a documented constant in src/constants/<area>.js`);
  const bad = checkValue(def.type, def.default);
  if (bad) throw new Error(`${where}: default ${JSON.stringify(def.default)} ${bad}`);
  if ('hubDefault' in def) {
    if (!scopes.includes('machine')) throw new Error(`${where}: hubDefault needs the machine scope (it is the hub machine's own default)`);
    const badHub = checkValue(def.type, def.hubDefault);
    if (badHub) throw new Error(`${where}: hubDefault ${JSON.stringify(def.hubDefault)} ${badHub}`);
  }
  return Object.freeze({
    level: 'essential',
    applies: 'immediately',
    enforcement: 'enforced',
    safetyRail: false,
    ...def,
    scopes: Object.freeze([...new Set(scopes)]),
  });
}
