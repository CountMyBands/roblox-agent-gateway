// @ts-check
// Stateless routing. Every Studio-bound call names its Studio as
// target_studio_id = "<machine>:<studio id>", and nothing is remembered
// between calls. The router merges every machine's tool catalog into one,
// merges every machine's Studio list, refuses what the rules refuse (each
// refusal a Decision naming its rule or constant), and gives each call the
// time limit its rule sets. A call that timed out is never sent again.
// v2: server.js tools(), callUnified(), callOnTarget(), parseTargetStudioId(),
// listStudios()/toolListStudios(), checkBackendAfterTimeout().
import { RuleRefusal } from '../rules/decision.js';
import { NotConnected, errorText, isServerError, isTimeout } from '../machines/backend.js';
import { fill, textOf, textResult } from './text.js';
import { pickPlaytestMachines } from './playtestPick.js';
import {
  GATEWAY_MODE, GATEWAY_READ_ONLY_TOOLS, TOOLS_HIDE_ONLY_WHEN_OFF_EVERYWHERE, TOOLS_INTENT_REQUIRED_TEXT, TOOLS_SHADOWED, TOOLS_INTENT_OPTIONAL_FOR, TOOLS_LEGACY_HIDDEN, TOOLS_LIST_OFFLINE_MACHINES,
  TOOLS_LIST_STUDIOS_REPLACE_SCHEMA, TOOLS_LIST_STUDIOS_REPLACE_SCHEMA_TEXT, TOOLS_REQUIRE_TARGET_STUDIO_ID, TOOLS_REQUIRE_TARGET_STUDIO_ID_TEXT,
  TOOLS_SCHEMA_SOURCE, TOOLS_SKILLS_GET_DESCRIPTION, TOOLS_SKILLS_LIST_DESCRIPTION, TOOLS_SKILLS_LOAD_ON_DEMAND,
} from '../constants/tools.js';
import {
  HEALTH_LIST_TIMEOUT_MS, HEALTH_LONG_CALL_TIMEOUT_MS, HEALTH_LONG_RUNNING_TOOLS, HEALTH_NEVER_RETRY_TIMED_OUT_CALLS, HEALTH_PING_TIMEOUT_MS, HEALTH_PROBE_TOOLS,
  HEALTH_RETRY_AFTER_TRANSPORT_FAILURE,
} from '../constants/health.js';
import { PLAYTESTS_TRANSITION_SPARES_BACKEND, PLAYTESTS_TRANSITION_TIMEOUT_MS, PLAYTESTS_TRANSITION_TOOLS } from '../constants/playtests.js';
import {
  AGENT_TEXT_INSTRUCTIONS_NO_MACHINES, AGENT_TEXT_REFUSALS_CALL_FAILED, AGENT_TEXT_REFUSALS_CALL_TIMED_OUT, AGENT_TEXT_REFUSALS_INVALID_TARGET,
  AGENT_TEXT_REFUSALS_TOOL_DISABLED, AGENT_TEXT_REFUSALS_TOOL_DISABLED_ON_MACHINE, AGENT_TEXT_REFUSALS_TOOL_NOT_ON_MACHINE,
  AGENT_TEXT_REFUSALS_TRANSITION_TIMED_OUT,
} from '../constants/agentText.js';

/**
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('./activity.js').Activity} Activity
 * @typedef {import('../machines/backend.js').Backend} Backend
 * @typedef {import('../machines/backend.js').Tool} Tool
 * @typedef {import('./text.js').ToolResult} ToolResult
 * @typedef {import('../rules/decision.js').DecisionInit} DecisionInit
 * @typedef {import('./playtestPick.js').PickMachine} PickMachine
 * @typedef {{fullId: string, machine: string, studioId: string, backend: Backend}} Target
 * @typedef {{name: string, label: string, state: string, autoPick: boolean, hub?: true}} MachineRow
 * @typedef {{target_studio_id: string, name: string, state: 'ok'}} StudioRow
 */

// Studio's own names for these tools and fields (protocol, not policy).
const LIST_TOOL = 'list_roblox_studios';
const SKILL_TOOLS = /** @type {const} */ ([['list_roblox_skills', TOOLS_SKILLS_LIST_DESCRIPTION], ['get_roblox_skill', TOOLS_SKILLS_GET_DESCRIPTION]]);
const ALWAYS_LOAD = 'anthropic/alwaysLoad';

export class Router {
  /**
   * @param {{rules: Registry, activity: Activity, backends: Backend[], mode?: 'observe'|'full'}} o
   *   mode: what the gateway may do; GATEWAY_MODE (observe until the cut-over) unless a test or dev run passes its own
   */
  constructor({ rules, activity, backends, mode = GATEWAY_MODE }) {
    this.rules = rules;
    this.activity = activity;
    /** @type {'observe'|'full'} observe forwards read-only tools only (GATEWAY_MODE) */
    this.mode = mode;
    /** @type {Map<string, Backend>} in machine-file order */
    this.backends = new Map(backends.map((b) => [b.id, b]));
    /** @type {Set<string>} machines whose MCP server is being pinged after a timeout */
    this.checking = new Set();
  }

  /** Machines that are on, in order. */
  enabled() {
    return [...this.backends.values()].filter((b) => b.enabled);
  }

  /** The hub (machines.hub), or the first local machine when unset, remote or off. @returns {string|null} */
  hub() {
    const local = this.enabled().filter((b) => !b.remote);
    const named = this.rules.get('machines.hub');
    if (named && local.some((b) => b.id === named)) return named;
    return local[0]?.id ?? null;
  }

  /** A machine name for examples: the hub, else the first machine. */
  hubName() {
    return this.hub() ?? this.enabled()[0]?.id ?? 'machine';
  }

  /** Enabled machines that allow playtests (playtests.allowed), in machine order. @returns {string[]} */
  playtestMachines() {
    return this.enabled().filter((b) => this.rules.get('playtests.allowed', { machine: b.id }) === true).map((b) => b.id);
  }

  /**
   * Where a test copy may go, best first (see playtestPick.js). The caller
   * supplies what the router does not track: open copies, queue lengths and
   * sign-in state per machine.
   * @param {{asked?: string|null, state?: Record<string, Partial<Pick<PickMachine, 'copies'|'queue'|'signIn'>>>}} [o]
   */
  pickPlaytestMachines({ asked, state = {} } = {}) {
    const machines = [...this.backends.values()].map((b) => ({ id: b.id, label: b.label, enabled: b.enabled, state: b.state, ...state[b.id] }));
    return pickPlaytestMachines({ rules: this.rules, machines, hub: this.hub(), asked });
  }

  // ------------------------------------------------------------------ refusals

  /** @param {Omit<DecisionInit, 'action'>} init @returns {never} */
  #refuse(init) {
    throw new RuleRefusal(this.activity.decide({ action: 'refuse', ...init }));
  }

  /**
   * The Studio a call is for, or a refusal naming the rule (or constant) that stops it.
   * @param {*} raw @param {string} tool @returns {Target}
   */
  target(raw, tool) {
    const fullId = String(raw ?? '').trim();
    const colon = fullId.indexOf(':');
    if (colon <= 0 || !fullId.slice(colon + 1)) {
      this.#refuse({
        constant: 'tools.TOOLS_REQUIRE_TARGET_STUDIO_ID', summary: `Refused '${tool}': no usable target_studio_id`,
        agentText: AGENT_TEXT_REFUSALS_INVALID_TARGET,
        detail: { tool, given: fullId || '(missing)', hubName: this.hubName() },
      });
    }
    const machine = fullId.slice(0, colon);
    const studioId = fullId.slice(colon + 1);
    const backend = this.backends.get(machine);
    if (!backend || !backend.enabled) {
      this.#refuse({
        rule: 'machines.enabled', machine, studio: fullId,
        summary: backend ? `Refused '${tool}' on ${fullId}: machine '${machine}' is turned off` : `Refused '${tool}' on ${fullId}: no machine is named '${machine}'`,
        detail: { tool, machine, target: fullId, known: Boolean(backend) },
      });
    }
    return { fullId, machine, studioId, backend };
  }

  /** The machine part of a target_studio_id, for Decision context. @param {*} raw */
  #machineOf(raw) {
    const s = String(raw ?? '');
    const i = s.indexOf(':');
    return i > 0 && this.backends.has(s.slice(0, i)) ? s.slice(0, i) : undefined;
  }

  // ------------------------------------------------------------------ time limits

  /**
   * How long a call may take, and what says so: a rule id, or for a limit
   * fixed in code the constant's 'area.NAME'.
   * @param {string} tool @param {string} machine @returns {{ms: number, rule: string}}
   */
  timeoutFor(tool, machine) {
    const ctx = { machine };
    const pick = (/** @type {string} */ rule) => ({ ms: /** @type {number} */ (this.rules.get(rule, ctx)), rule });
    if (tool === LIST_TOOL) return { ms: HEALTH_LIST_TIMEOUT_MS, rule: 'health.HEALTH_LIST_TIMEOUT_MS' };
    if (HEALTH_LONG_RUNNING_TOOLS.includes(tool)) return { ms: HEALTH_LONG_CALL_TIMEOUT_MS, rule: 'health.HEALTH_LONG_CALL_TIMEOUT_MS' };
    if (PLAYTESTS_TRANSITION_TOOLS.includes(tool)) return { ms: PLAYTESTS_TRANSITION_TIMEOUT_MS, rule: 'playtests.PLAYTESTS_TRANSITION_TIMEOUT_MS' };
    if (HEALTH_PROBE_TOOLS.includes(tool)) return pick('health.probeTimeoutMs');
    return pick('health.callTimeoutMs');
  }

  // ------------------------------------------------------------------ the tool catalog

  /** Tools turned off on one machine (its value replaces the global one). @param {string} machine @returns {Set<string>} */
  #offOn(machine) {
    return new Set(this.rules.get('tools.disabled', { machine }));
  }

  /** Every machine's tools merged into the one catalog agents see. @returns {Tool[]} */
  tools() {
    const r = this.rules;
    const sources = this.enabled().filter((b) => TOOLS_LIST_OFFLINE_MACHINES || b.state === 'connected');
    /** @type {Map<string, Tool>} */
    const merged = new Map();
    switch (TOOLS_SCHEMA_SOURCE) {
      case 'firstEnabledMachine':
      default:
        for (const b of sources) for (const tool of b.tools) if (!merged.has(tool.name)) merged.set(tool.name, structuredClone(tool));
    }
    for (const name of TOOLS_LEGACY_HIDDEN) merged.delete(name);

    const listTool = merged.get(LIST_TOOL);
    if (listTool && TOOLS_LIST_STUDIOS_REPLACE_SCHEMA) {
      const names = this.enabled().map((b) => b.id).join(', ') || AGENT_TEXT_INSTRUCTIONS_NO_MACHINES;
      listTool.description = fill(TOOLS_LIST_STUDIOS_REPLACE_SCHEMA_TEXT, { machines: names });
      listTool.inputSchema = { type: 'object', properties: { compact: { type: 'boolean', description: 'One row per Studio.' } }, additionalProperties: false };
    }
    if (TOOLS_SKILLS_LOAD_ON_DEMAND) {
      for (const [name, description] of SKILL_TOOLS) {
        const tool = merged.get(name);
        if (!tool) continue;
        tool.description = description;
        if (tool._meta) {
          delete tool._meta[ALWAYS_LOAD];
          if (!Object.keys(tool._meta).length) delete tool._meta;
        }
      }
    }
    if (TOOLS_REQUIRE_TARGET_STUDIO_ID) {
      const description = fill(TOOLS_REQUIRE_TARGET_STUDIO_ID_TEXT, { hubName: this.hubName() });
      for (const [name, tool] of merged) {
        if (name === LIST_TOOL) continue;
        const schema = tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object' };
        schema.type ||= 'object';
        schema.properties ||= {};
        // The gateway fills Studio's studio_id from target_studio_id.
        if (schema.properties.studio_id) {
          delete schema.properties.studio_id;
          if (Array.isArray(schema.required)) schema.required = schema.required.filter((/** @type {string} */ x) => x !== 'studio_id');
        }
        schema.properties.target_studio_id = { type: 'string', description };
        schema.required = [...new Set([...(Array.isArray(schema.required) ? schema.required : []), 'target_studio_id'])];
        tool.inputSchema = schema;
      }
    }

    const globalOff = new Set([...r.get('tools.disabled'), ...TOOLS_SHADOWED]);
    const listed = [...merged.values()].filter((tool) => {
      if (globalOff.has(tool.name)) return false;
      const providers = sources.filter((b) => b.tools.some((x) => x.name === tool.name));
      const off = providers.filter((b) => this.#offOn(b.id).has(tool.name)).length;
      if (!providers.length || !off) return true;
      return TOOLS_HIDE_ONLY_WHEN_OFF_EVERYWHERE ? off < providers.length : false;
    });
    return listed.map((tool) => this.#withIntent(tool)); // TOOLS_INTENT_REQUIRED
  }

  /** Every tool takes an intent, required unless it only reads. @param {Tool} tool @returns {Tool} */
  #withIntent(tool) {
    const schema = tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : {};
    const required = Array.isArray(schema.required) ? schema.required : [];
    const optional = TOOLS_INTENT_OPTIONAL_FOR.includes(tool.name);
    return {
      ...tool,
      inputSchema: {
        ...schema,
        type: schema.type || 'object',
        properties: { ...(schema.properties || {}), intent: { type: 'string', description: TOOLS_INTENT_REQUIRED_TEXT } },
        required: optional ? required : [...new Set([...required, 'intent'])],
      },
    };
  }

  // ------------------------------------------------------------------ calls

  /**
   * One agent tool call. Never throws for a refusal: the agent gets the
   * Decision's text, naming the rule.
   * @param {string} name @param {Record<string, *>} [rawArgs] @returns {Promise<ToolResult>}
   */
  async call(name, rawArgs = {}) {
    // The intent is for History only; no machine or Studio sees it.
    const { intent: _intent, ...args } = rawArgs ?? {};
    try {
      return await this.#call(name, args);
    } catch (e) {
      if (e instanceof RuleRefusal) return textResult(e.message, true);
      return textResult(`Gateway could not run '${name}': ${errorText(e)}`, true);
    }
  }

  /** @param {string} name @param {Record<string, *>} args @returns {Promise<ToolResult>} */
  async #call(name, args) {
    const r = this.rules;
    const machine = this.#machineOf(args.target_studio_id);
    const studio = machine ? String(args.target_studio_id) : undefined;
    const tool = name;
    if (TOOLS_SHADOWED.includes(name)) {
      this.#refuse({ constant: 'tools.TOOLS_SHADOWED', machine, studio, summary: `Refused '${name}': replaced by the gateway's own tool`, agentText: AGENT_TEXT_REFUSALS_TOOL_DISABLED, detail: { tool } });
    }
    if (r.get('tools.disabled').includes(name)) {
      this.#refuse({ rule: 'tools.disabled', machine, studio, summary: `Refused '${name}': turned off`, agentText: AGENT_TEXT_REFUSALS_TOOL_DISABLED, detail: { tool } });
    }
    if (this.mode !== 'full' && !GATEWAY_READ_ONLY_TOOLS.includes(name)) {
      this.#refuse({ constant: 'tools.GATEWAY_MODE', machine, studio, summary: `Refused '${name}': observe mode forwards read-only tools only`, detail: { tool } });
    }
    if (name === LIST_TOOL) return this.listStudiosTool(args);

    const target = this.target(args.target_studio_id, name);
    const { backend } = target;
    const where = { machine: target.machine, studio: target.fullId };
    if (!backend.tools.some((x) => x.name === name)) {
      this.#refuse({ constant: 'agentText.AGENT_TEXT_REFUSALS_TOOL_NOT_ON_MACHINE', ...where, summary: `Refused '${name}': machine '${target.machine}' does not offer it`, agentText: AGENT_TEXT_REFUSALS_TOOL_NOT_ON_MACHINE, detail: { tool, machine: target.machine, label: backend.label } });
    }
    if (this.#offOn(target.machine).has(name)) {
      this.#refuse({ rule: 'tools.disabled', ...where, summary: `Refused '${name}': turned off on '${target.machine}'`, agentText: AGENT_TEXT_REFUSALS_TOOL_DISABLED_ON_MACHINE, detail: { tool, machine: target.machine, label: backend.label } });
    }
    const { target_studio_id: _t, ...rest } = args;
    return this.#callOnTarget(target, name, this.#withStudioId(backend, name, rest, target.studioId));
  }

  /** Studio takes the Studio per call as studio_id; agents only see target_studio_id. @param {Backend} backend @param {string} name @param {Record<string, *>} args @param {string} studioId */
  #withStudioId(backend, name, args, studioId) {
    const tool = backend.tools.find((x) => x.name === name);
    return tool?.inputSchema?.properties?.studio_id ? { ...args, studio_id: studioId } : args;
  }

  /**
   * Sends one call; if the link to the machine broke (nothing reached Studio),
   * restarts it and sends once more, as HEALTH_RETRY_AFTER_TRANSPORT_FAILURE says.
   * Timeouts and Studio's own errors are thrown as they are.
   * @param {Backend} backend @param {string} name @param {Record<string, *>} args @param {number} timeoutMs @param {string} [studio]
   */
  async #send(backend, name, args, timeoutMs, studio) {
    const generation = backend.generation;
    try {
      return await backend.call(name, args, timeoutMs);
    } catch (e) {
      // A machine that could not be reached got nothing, and was just tried.
      if (e instanceof NotConnected || isTimeout(e) || isServerError(e) || !backend.enabled || !HEALTH_RETRY_AFTER_TRANSPORT_FAILURE) throw e;
      this.activity.decide({
        constant: 'health.HEALTH_RETRY_AFTER_TRANSPORT_FAILURE', action: 'retry', machine: backend.id, studio,
        summary: `Resent '${name}' once: the link to '${backend.id}' broke mid-call (${errorText(e)})`,
        detail: { tool: name, error: errorText(e) },
      });
      if (backend.generation !== generation) await backend.connect();
      else await backend.restart(`link broke during '${name}'${studio ? ` on ${studio}` : ''}: ${errorText(e)}`);
      return backend.call(name, args, timeoutMs);
    }
  }

  /**
   * @param {Target} target @param {string} name @param {Record<string, *>} args
   * @param {{resent?: boolean}} [o] @returns {Promise<ToolResult>}
   */
  async #callOnTarget(target, name, args, { resent = false } = {}) {
    const { backend, fullId, machine } = target;
    const limit = this.timeoutFor(name, machine);
    try {
      return /** @type {ToolResult} */ (await this.#send(backend, name, args, limit.ms, fullId));
    } catch (e) {
      if (e instanceof NotConnected || !isTimeout(e)) {
        const text = fill(AGENT_TEXT_REFUSALS_CALL_FAILED, { target: fullId, machine, label: backend.label, tool: name, error: errorText(e) });
        this.activity.event({ type: 'call-failed', machine, studio: fullId, tool: name, message: text });
        return textResult(text, true);
      }
      // Only a machine whose MCP server stopped answering is restarted.
      void this.#checkAfterTimeout(backend, fullId, name);
      if (!resent && !HEALTH_NEVER_RETRY_TIMED_OUT_CALLS) {
        this.activity.decide({
          constant: 'health.HEALTH_NEVER_RETRY_TIMED_OUT_CALLS', action: 'retry', machine, studio: fullId,
          summary: `Resent '${name}' to ${fullId} after it timed out (the rail is off)`, detail: { tool: name, timeoutMs: limit.ms, timeoutRule: limit.rule },
        });
        return this.#callOnTarget(target, name, args, { resent: true });
      }
      const transition = PLAYTESTS_TRANSITION_TOOLS.includes(name) && PLAYTESTS_TRANSITION_SPARES_BACKEND;
      const d = this.activity.decide({
        constant: 'health.HEALTH_NEVER_RETRY_TIMED_OUT_CALLS', action: 'skip', machine, studio: fullId,
        summary: `'${name}' on ${fullId} got no answer within ${limit.ms / 1000} s (${limit.rule}); not resent`,
        agentText: transition ? AGENT_TEXT_REFUSALS_TRANSITION_TIMED_OUT : AGENT_TEXT_REFUSALS_CALL_TIMED_OUT,
        detail: { tool: name, target: fullId, seconds: Math.round(limit.ms / 1000), minutes: Math.round(limit.ms / 1000 / 60), marked: '', timeoutMs: limit.ms, timeoutRule: limit.rule, resent },
      });
      return textResult(d.forAgent(), true);
    }
  }

  /**
   * After a timeout: ping the machine's MCP server, and restart it only if
   * the server itself no longer answers. One slow Studio never restarts it.
   * @param {Backend} backend @param {string} fullId @param {string} tool
   */
  async #checkAfterTimeout(backend, fullId, tool) {
    if (this.checking.has(backend.id)) return;
    this.checking.add(backend.id);
    try {
      if (await backend.answersPing()) return;
      if (backend.state !== 'connected') return; // already down and reconnecting
      const ms = HEALTH_PING_TIMEOUT_MS;
      this.activity.decide({
        constant: 'health.HEALTH_PING_TIMEOUT_MS', action: 'restart', machine: backend.id, studio: fullId,
        summary: `Restarting '${backend.id}': its MCP server did not answer a ping within ${ms / 1000} s after '${tool}' on ${fullId} timed out`,
        detail: { tool, target: fullId },
      });
      await backend.restart(`no ping answer after '${tool}' on ${fullId} timed out`).catch(() => {});
    } finally {
      this.checking.delete(backend.id);
    }
  }

  // ------------------------------------------------------------------ the Studio list

  /** @param {*} result @returns {{id: *, name?: *}[]|null} */
  static parseStudios(result) {
    try {
      const data = JSON.parse(textOf(result));
      if (Array.isArray(data?.studios)) return data.studios;
      if (Array.isArray(data)) return data;
    } catch { /* not JSON */ }
    return null;
  }

  /**
   * Every enabled machine's open Studios, machine-prefixed, in machine order.
   * A machine that can't list adds a problem line instead.
   * @returns {Promise<{machines: MachineRow[], studios: StudioRow[], problems: string[]}>}
   */
  async listStudios() {
    const backends = this.enabled();
    const per = await Promise.all(backends.map(async (b) => {
      const limit = this.timeoutFor(LIST_TOOL, b.id);
      try {
        const result = await this.#send(b, LIST_TOOL, {}, limit.ms);
        if (result.isError) return { problem: `${b.id}: ${textOf(result)}` };
        const parsed = Router.parseStudios(result);
        if (!parsed) return { problem: `${b.id}: could not parse its Studio list` };
        return {
          studios: parsed.map((s) => {
            const id = String(s.id);
            // A Studio is sometimes listed before its window has a title.
            const name = typeof s.name === 'string' && s.name.trim() && s.name.trim() !== id ? s.name.trim() : id;
            return /** @type {StudioRow} */ ({ target_studio_id: `${b.id}:${id}`, name, state: 'ok' });
          }),
        };
      } catch (e) {
        return { problem: isTimeout(e) && !(e instanceof NotConnected) ?`${b.id}: no answer within ${limit.ms / 1000} s (${limit.rule})` : `${b.id}: ${errorText(e)}` };
      }
    }));
    const hub = this.hub();
    return {
      machines: backends.map((b) => ({ name: b.id, label: b.label, state: b.state, autoPick: this.rules.get('playtests.autoPick', { machine: b.id }), ...(b.id === hub ? { hub: /** @type {const} */ (true) } : {}) })),
      studios: per.flatMap((p) => p.studios ?? []),
      problems: per.flatMap((p) => (p.problem ? [p.problem] : [])),
    };
  }

  /** list_roblox_studios as agents get it. @param {{compact?: boolean}} args @returns {Promise<ToolResult>} */
  async listStudiosTool(args) {
    const { machines, studios, problems } = await this.listStudios();
    const extra = problems.length ? { problems } : {};
    if (args.compact === true) {
      return textResult(JSON.stringify({
        machines: machines.map((m) => `${m.name}:${m.state}${m.hub ? ',hub' : ''}${m.autoPick === false ? ',noAutoPick' : ''}`),
        columns: ['target_studio_id', 'name', 'placeId', 'flags'],
        studios: studios.map((s) => [s.target_studio_id, s.name, null, '']),
        ...extra,
      }));
    }
    return textResult(JSON.stringify({ machines, studios, ...extra }));
  }

  /** For status views. */
  status() {
    return { hub: this.hub(), mode: this.mode, machines: [...this.backends.values()].map((b) => b.summary()) };
  }
}
