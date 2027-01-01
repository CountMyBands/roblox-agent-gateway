// @ts-check
// settings_list, settings_get, settings_update and settings_revert: the
// gateway's settings over MCP, so an agent can set up someone's gateway the
// way they would on the dashboard's Settings page. The same service the
// dashboard uses (src/core/settings.js) checks, stores, records and applies
// each change. Safety rails are refused, but for an agent
// a person gave the power Settings (core/agentAccess.js), and locked rules always; settings hold no secrets (keys, tokens and pairing
// codes live in the secret store, never in a rule). machine_rename renames a
// machine through the machines registry (its name now; its id, derived from
// the name, at the next gateway start; the old id then stops working).
import { textResult, errorText } from '../../core/text.js';

/**
 * @typedef {import('../../core/settings.js').Settings} Settings
 * @typedef {import('../../core/text.js').ToolResult} ToolResult
 * @typedef {import('../../rules/define.js').RuleType} RuleType
 */

/** @param {*} value @returns {ToolResult} */
const json = (value) => /** @type {*} */ ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError: false });
/** @param {*} e @returns {ToolResult} */
const failed = (e) => textResult(errorText(e), true);
const RECENT_CHANGES = 5; // not-a-rule: how many of a setting's past changes settings_get shows

/** A rule's type as an agent needs it to give a value. @param {RuleType} t */
function typeOf(t) {
  const out = /** @type {Record<string, *>} */ ({ kind: t.kind });
  for (const k of /** @type {const} */ (['unit', 'min', 'max', 'options', 'item', 'nullable'])) if (t[k] !== undefined) out[k] = t[k];
  return out;
}

/**
 * @typedef {object} Renamer the machines registry's rename side (src/machines/registry.js)
 * @property {(machine: string, o: {label?: string, id?: string, by: string}) => *} rename
 * @property {(machine: string, o: {label?: string, id?: string}) => {nextId: string, taken: string|null}} previewId
 */

/**
 * @param {{settings: () => Settings|null, machines: () => string[], exampleMachine: () => string, renamer?: () => Renamer|null, lacksSwitch?: import('../../core/deviceSwitches.js').DeviceSwitches['lacksFor']}} ctx
 *   settings: the gateway's settings service (null until the gateway has built it)
 *   renamer: the machines registry, once it can rename (null before)
 *   lacksSwitch: the switch a caller's paired device lacks for a setting (core/deviceSwitches.js)
 */
export function createFeature({ settings, machines, exampleMachine, renamer = () => null, lacksSwitch = () => null }) {
  const svc = () => {
    const s = settings();
    if (!s) throw new Error('Settings are not ready yet; try again in a moment.');
    return s;
  };

  /** One rule as the tools show it. @param {*} r from Settings.list() @param {boolean} full every machine's value, not only the ones set there @param {*} [callCtx] the call: an agent with a key may change more */
  function row(r, full, callCtx) {
    const s = svc();
    const no = s.agentRefusal(s.def(r.id), callCtx?.agent, r.scopes.includes('machine') && Array.isArray(callCtx?.agent?.machines) ? callCtx.agent.machines[0] : null);
    const why = no?.reason ?? lacksSwitch(r, callCtx);
    const machineValues = r.machines ? Object.fromEntries(Object.entries(r.machines).filter(([, v]) => full || /** @type {*} */ (v).from === 'machine').map(([m, v]) => [m, /** @type {*} */ (v).value])) : undefined;
    return {
      id: r.id, title: r.title, group: r.group, type: typeOf(r.type), scopes: r.scopes, default: r.default,
      ...(r.global ? { value: r.global.value } : {}),
      ...(machineValues && (full || Object.keys(machineValues).length) ? { machines: machineValues } : {}),
      agentsMayChange: !why, ...(why ? { why_not: why } : {}),
      why: r.why,
    };
  }

  /** @param {Record<string, *>} args @param {*} [callCtx] */
  function list(args, callCtx) {
    const group = typeof args.group === 'string' && args.group ? args.group : null;
    const all = svc().list(null).rules;
    const rows = all.filter((r) => !group || r.group === group).map((r) => row(r, false, callCtx));
    return json({ machines: machines(), groups: [...new Set(all.map((r) => r.group))], settings: rows });
  }

  /** @param {Record<string, *>} args @param {*} [callCtx] */
  function get(args, callCtx) {
    const s = svc();
    const def = s.def(args.rule);
    const r = s.list(null).rules.find((x) => x.id === def.id);
    const changes = s.history().filter((c) => c.rule === def.id).slice(-RECENT_CHANGES).reverse()
      .map((c) => ({ id: c.id, at: c.at, by: c.by, ...(c.target ? { machine: c.target } : {}), ...(c.from !== undefined ? { from: c.from } : {}), ...(c.to !== undefined ? { to: c.to } : {}) }));
    return json({ ...row(r, true, callCtx), applies: def.applies ?? null, recentChanges: changes });
  }

  /** The scope a call names: a machine's own value, or the value everywhere. @param {Record<string, *>} args */
  function scopeOf(args) {
    const s = svc();
    const def = s.def(args.rule);
    const machine = typeof args.machine === 'string' && args.machine.trim() ? args.machine.trim() : null;
    if (machine) {
      if (!def.scopes.includes('machine')) throw new Error(`'${def.title}' (${def.id}) has one value for every machine; leave out machine.`);
      return { scope: /** @type {const} */ ('machine'), target: machine };
    }
    if (!def.scopes.includes('global')) throw new Error(`'${def.title}' (${def.id}) is set per machine: name one in machine (${machines().join(', ') || 'none'}).`);
    return { scope: /** @type {const} */ ('global'), target: undefined };
  }

  /** @param {Record<string, *>} args @param {*} callCtx */
  function update(args, callCtx) {
    const reset = args.reset === true;
    if (!reset && !('value' in args)) throw new Error('Give a value, or reset: true to go back to the value below (the default, or the one every machine has).');
    const where = scopeOf(args);
    const out = svc().set({ rule: args.rule, ...where, value: reset ? undefined : args.value, reset, by: 'agent', who: callCtx?.intent || undefined, agent: callCtx?.agent });
    return json({ ok: true, change: { id: out.change.id, rule: out.change.rule, ...(out.change.target ? { machine: out.change.target } : {}), from: out.change.from ?? null, to: out.change.to ?? null }, effective: out.effective });
  }

  /** @param {Record<string, *>} args @param {*} callCtx */
  function revert(args, callCtx) {
    const id = args.change_id;
    const who = callCtx?.intent || undefined;
    const out = id !== undefined && id !== null && id !== ''
      ? svc().revert({ id: String(id), by: 'agent', who, agent: callCtx?.agent })
      : svc().revert({ rule: args.rule, ...scopeOf(args), by: 'agent', who, agent: callCtx?.agent });
    return json({ ok: true, change: { id: out.change.id, rule: out.change.rule, ...(out.change.target ? { machine: out.change.target } : {}), to: out.change.to ?? null, ...(out.change.reverts ? { undid: out.change.reverts } : {}) }, effective: out.effective });
  }

  /** @param {Record<string, *>} args @param {*} callCtx */
  function rename(args, callCtx) {
    const reg = renamer();
    if (!reg || typeof reg.rename !== 'function') throw new Error('This gateway cannot rename machines yet; the user can rename one in Settings, on its machine page.');
    const machine = typeof args.machine === 'string' ? args.machine.trim() : '';
    if (!machine) throw new Error(`Name the machine to rename (${machines().join(', ') || 'none'}).`);
    if (!('name' in args) && !('id' in args)) throw new Error('Give a new name, an id, or both.');
    const o = { ...('name' in args ? { label: String(args.name ?? '') } : {}), ...('id' in args ? { id: String(args.id ?? '') } : {}) };
    if (args.dry_run === true) return json({ ok: true, dryRun: true, machine, ...reg.previewId(machine, o) });
    const out = reg.rename(machine, { ...o, by: 'agent' });
    const note = out?.pending ? 'The new id applies at the next gateway start; the old id then stops working (calls with it are refused, naming the new one).' : undefined;
    void callCtx;
    return json({ ...out, ...(note ? { note } : {}) });
  }

  /** @param {(args: Record<string, *>, callCtx: *) => ToolResult} fn */
  const guarded = (fn) => async (/** @type {Record<string, *>} */ args, /** @type {*} */ callCtx) => {
    try { return fn(args ?? {}, callCtx); } catch (e) { return failed(e); }
  };

  const machineArg = () => ({ type: 'string', description: `A machine id from settings_list's machines, e.g. '${exampleMachine()}': that machine's own value. Leave out for the value every machine has.` });

  const tools = [
    {
      name: 'settings_list',
      description: "List the gateway's settings (the dashboard's Settings page): each one's id, title, type, default, value everywhere, the machines with their own value, whether agents may change it, and why it exists. Read-only.",
      inputSchema: { type: 'object', properties: { group: { type: 'string', description: 'Only this group (from groups), e.g. playtests.' } }, additionalProperties: false },
      readOnly: true,
      handler: guarded(list),
    },
    {
      name: 'settings_get',
      description: "One setting in full: its value on every machine, where each value comes from, and its last changes (with ids settings_revert takes). Read-only.",
      get inputSchema() {
        return { type: 'object', properties: { rule: { type: 'string', description: 'The setting id from settings_list, e.g. playtests.order.' } }, required: ['rule'], additionalProperties: false };
      },
      readOnly: true,
      handler: guarded(get),
    },
    {
      name: 'settings_update',
      description: "Change one setting, as the user would on the dashboard: the value everywhere, or one machine's own value. Checked against the setting's type; recorded in the settings history and Activity, and it applies at once (or when its 'applies' says). Safety rails and locked settings are refused: tell the user to change those in Settings. An agent the user gave the power Settings (agent_access) may change most safety rails.",
      get inputSchema() {
        return {
          type: 'object',
          properties: {
            rule: { type: 'string', description: 'The setting id from settings_list.' },
            value: { description: "The new value, of the setting's type (a number, true/false, one of its options, text, or a list)." },
            machine: machineArg(),
            reset: { type: 'boolean', description: 'true: remove this value instead, so the one below applies (the default, or the one every machine has).' },
          },
          required: ['rule'], additionalProperties: false,
        };
      },
      handler: guarded(update),
    },
    {
      name: 'settings_revert',
      description: "Undo one recorded settings change (change_id from settings_get), or reset a setting to the value below it (rule, and machine for a machine's own value). Same refusals as settings_update.",
      get inputSchema() {
        return {
          type: 'object',
          properties: {
            change_id: { type: 'string', description: "A change's id from settings_get's recentChanges." },
            rule: { type: 'string', description: 'Instead of change_id: the setting to reset.' },
            machine: machineArg(),
          },
          additionalProperties: false,
        };
      },
      handler: guarded(revert),
    },
    {
      name: 'machine_rename',
      description: "Rename a machine, as on its Settings page: its name shows at once; its id (lower snake_case, from the name unless given) changes at the next gateway start, and the old id then stops working (calls with it are refused, naming the new one). dry_run: true only says what the id would be and whether it is taken.",
      get inputSchema() {
        return {
          type: 'object',
          properties: {
            machine: { type: 'string', description: `The machine's id now (or a former id), e.g. '${exampleMachine()}'.` },
            name: { type: 'string', description: "The new name, exactly as it should show. '' goes back to the name in the machines file." },
            id: { type: 'string', description: "A fixed id instead of one from the name (lower snake_case). '' follows the name again." },
            dry_run: { type: 'boolean', description: 'true: change nothing, only answer the id it would get and whether another machine has it.' },
          },
          required: ['machine'], additionalProperties: false,
        };
      },
      handler: guarded(rename),
    },
  ];

  return { name: 'settings', tools };
}
