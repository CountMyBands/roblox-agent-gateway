// @ts-check
// Stateless routing. Every Studio-bound call names its Studio as
// target_studio_id = "<machine>:<studio id>", and nothing is remembered
// between calls. The router merges every machine's tool catalog into one,
// merges every machine's Studio list, refuses what the rules refuse (each
// refusal a Decision naming its rule or constant), and gives each call the
// time limit its rule sets (a gateway tool sending a Studio call through
// forward() may give it its own limit, capped at HEALTH_FORWARD_TIMEOUT_MAX_MS).
// A call that timed out, or whose link broke while it ran, is never sent again.
//
// The gateway's own tools come from the feature modules (src/features/*),
// registered with use(): a gateway-own tool runs its handler; one with
// extendsStudioTool: true wraps the Studio tool of the same name (listed as
// tool.describe(studioTool), called as handler(args, {forward})); a hidden one
// is callable but never listed. The hooks the features give (the studios
// feature's breaker, the playtest hints, test-copy touches, saved images,
// recordings) are applied to every Studio-bound call here.
// v2: server.js tools(), callUnified(), callOnTarget(), parseTargetStudioId(),
// listStudios()/toolListStudios(), checkBackendAfterTimeout().
import { RuleRefusal } from '../rules/decision.js';
import { NotConnected, StudioDisconnected, errorText, isTimeout, linkBroke, neverSent } from '../machines/backend.js';
import { fill, textOf, textResult } from './text.js';
import { pickPlaytestMachines } from './playtestPick.js';
import { openPlaceHere, playtestsHere } from './machineMode.js';
import { formerId } from '../machines/machineId.js';
import { FileProblem } from './callerFiles.js';
import { Clients } from './clients.js';
import { faultFromText, faultOf, markFault, refusalFault } from './fault.js';
import { DATA_HISTORY_ERROR_CHARS } from '../constants/data.js';
import {
  GATEWAY_MODE, GATEWAY_READ_ONLY_TOOLS, TOOLS_HIDE_ONLY_WHEN_OFF_EVERYWHERE, TOOLS_INTENT_REQUIRED_TEXT, TOOLS_SHADOWED, TOOLS_INTENT_OPTIONAL_FOR, TOOLS_LEGACY_HIDDEN, TOOLS_LIST_OFFLINE_MACHINES,
  TOOLS_ANY_STUDIO, TOOLS_LIST_STUDIOS_REPLACE_SCHEMA, TOOLS_LIST_STUDIOS_REPLACE_SCHEMA_TEXT, TOOLS_MACHINE_ARGUMENT, TOOLS_REQUIRE_TARGET_STUDIO_ID, TOOLS_REQUIRE_TARGET_STUDIO_ID_TEXT,
  TOOLS_SCHEMA_SOURCE, TOOLS_SKILLS_GET_DESCRIPTION, TOOLS_SKILLS_LIST_DESCRIPTION, TOOLS_SKILLS_LOAD_ON_DEMAND, TOOLS_SCREEN_CAPTURE_DESCRIPTION_SUFFIX, TOOLS_VIDEO_CAPTURE_DESCRIPTION_SUFFIX,
} from '../constants/tools.js';
import {
  HEALTH_ASKED_TIMEOUT_MARGIN_MS, HEALTH_ASKED_TIMEOUT_TOOLS, HEALTH_FORWARD_TIMEOUT_MAX_MS, HEALTH_LIST_TIMEOUT_MS, HEALTH_LONG_CALL_TIMEOUT_MS, HEALTH_LONG_RUNNING_TOOLS, HEALTH_NEVER_RETRY_TIMED_OUT_CALLS,
  HEALTH_PROBE_TOOLS,
  HEALTH_RETRY_AFTER_TRANSPORT_FAILURE,
} from '../constants/health.js';
import { MACHINES_OLD_ID_REFUSED } from '../constants/machines.js';
import { PLAYTESTS_MACHINE_NEEDS_TOOL, PLAYTESTS_TRANSITION_SPARES_BACKEND, PLAYTESTS_TRANSITION_TIMEOUT_MS, PLAYTESTS_TRANSITION_TOOLS } from '../constants/playtests.js';
import {
  APP_UPDATE_HOLDS_INTENT_CHARS, APP_UPDATE_HOLDS_LIST_MAX, APP_UPDATE_LETS_COLLECTS_THROUGH, APP_UPDATE_LETS_CANCELS_THROUGH, APP_UPDATE_HOLDS_TOOLS, APP_UPDATE_HOLDS_TOOLS_TEXT, APP_UPDATE_DRAIN, APP_UPDATE_PENDING_TTL_MS, APP_UPDATE_WAITS_FOR_PLAYTESTS, APP_UPDATE_QUEUES_HELD_CALLS,
  APP_UPDATE_DRAIN_WAIT_MAX_MS, APP_UPDATE_HELD_CALL_SEEN_MS, APP_UPDATE_HELD_CALL_STATE_TEXT, APP_UPDATE_LISTS_HELD_CALLS, APP_UPDATE_WAIT_MAX_MS,
} from '../constants/app.js';

/** What Studio's MCP server answers for a window it no longer has. */
const STUDIO_SAYS_GONE = /No Roblox Studio instances are connected|requested `studio_id` is not connected/;
/** HH:MMZ of a time (ISO string or ms), as the update refusal names it. @param {string|number} t */
const clock = (t) => `${new Date(t).toISOString().slice(11, 16)}Z`; // not-a-rule: the time part of an ISO string
import {
  AGENT_TEXT_INSTRUCTIONS_NO_MACHINES, AGENT_TEXT_MACHINE_RENAMED, AGENT_TEXT_REFUSALS_CALL_FAILED, AGENT_TEXT_REFUSALS_CALL_TIMED_OUT, AGENT_TEXT_REFUSALS_INVALID_TARGET, AGENT_TEXT_REFUSALS_LINK_BROKE, AGENT_TEXT_REFUSALS_NO_SUCH_TOOL,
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
 *
 * @typedef {object} FeatureTool  a tool a feature module provides (src/features/<area>/index.js)
 * @property {string} name
 * @property {string} description
 * @property {*} inputSchema
 * @property {boolean} readOnly                 observe mode runs only read-only tools
 * @property {boolean} [hidden]                 callable, never listed (old names)
 * @property {import('./agentAccess.js').Power} [access]  listed only for an agent with this power; its handler refuses the others
 * @property {boolean} [extendsStudioTool]      wraps the Studio tool of the same name
 * @property {(studioTool: Tool|undefined) => Tool} [describe]  with extendsStudioTool: the listed definition
 * @property {(args: Record<string, *>, callCtx: CallCtx) => Promise<ToolResult>} handler
 *
 * @typedef {object} CallCtx
 * @property {string} [intent]                  the call's intent (stripped from args)
 * @property {Record<string, *>} rawArgs        the call as the agent sent it
 * @property {string} [session]                the MCP session it came in, naming the client
 * @property {import('./agentAccess.js').Agent|{unknown: true}} [agent]  whom its key names (agentAccess.js); none for most agents
 * @property {(text: string) => void} [progress] says what a long call is doing; sent on its stream (keepAlive.js)
 * @property {(text: string) => void} [push]     the same, sent on its stream at once
 * @property {AbortSignal} [signal]              aborted when the client cancels the call (notifications/cancelled)
 * @property {import('./callerFiles.js').CallFiles} [files]  whose disk a path of this call is on, and the files of an agent on a paired PC
 * @property {(name: string, args: Record<string, *>, o?: ForwardOptions) => Promise<ToolResult>} forward  sends a Studio call as the router forwards Studio tools
 *
 * @typedef {object} ForwardOptions  how a gateway tool sends one Studio call (Router.forward)
 * @property {boolean} [capture]     false skips the recording hooks (the stop before Play stops)
 * @property {number} [timeoutMs]    this call's own time limit instead of the tool's usual one, capped at HEALTH_FORWARD_TIMEOUT_MAX_MS
 *   (run_playtest's unit run, rojo_connect's timeout_seconds + ROJO_CONNECT_CALL_MARGIN_SECONDS)
 * @property {string} [timeoutRule]  what sets that limit, for the Decision if it runs out (a rule id or 'area.NAME'); default: the calling tool's own limit
 * @property {boolean} [internal]    the gateway's own housekeeping script, not on an agent's behalf (copy_instance's and
 *   insert_instance's Luau): tools.disabled, which turns tools off for agents, does not apply to it
 *
 * @typedef {{fullId: string, machine: string}} StudioRef
 * @typedef {object} RouterHooks  what features add to every Studio-bound call (all optional)
 * @property {(tool: string, args: Record<string, *>, callCtx: {session?: string, agent?: CallCtx['agent']}) => void} [deviceMay]  refuses an agent's call that its paired device has no permission for (deviceSwitches.js)
 * @property {(call: StudioRef & {code: unknown, signal?: AbortSignal}, send: () => Promise<ToolResult>) => Promise<ToolResult>} [agentLuau]  an agent's execute_luau, sent on its turn when it starts a multi-client test (PLAYTESTS_AGENT_TESTS_TAKE_TURN)
 * @property {(target: StudioRef, tool: string, timeoutMs: number, send: () => Promise<*>) => Promise<*>} [guardCall]  the studios feature's per-Studio breaker
 * @property {(fullId: string, tool: string, timeoutMs?: number) => ToolResult|null} [timeoutAnswer]  what a timed-out call answers instead
 * @property {(fullId: string, tool: string) => Promise<unknown>} [transitionBarrier]  waits while Play starts or stops in that Studio (playtests.transitionWaitSeconds)
 * @property {(fullId: string) => string} [markedText]  the {marked} part of a timeout answer
 * @property {(o: {fullId: string, args: Record<string, *>, result: ToolResult}) => Promise<ToolResult>} [decorateResult]  playtest hints
 * @property {(fullId: string, result: ToolResult) => Promise<void>} [placeSaved]  save_place answered: close_studio knows what it covered
 * @property {(machine: string, studios: {id: string, name: string|null}[]) => void} [noteListed]  every Studio list, to the studios feature
 * @property {(fullId: string) => Promise<{text: string, replacedBy: string|null}|null>} [targetGone]  a failed call's Studio is no longer open: what to tell the agent (HEALTH_LIST_FROM_MAP)
 * @property {(o: {machine: string, studio: string, tool: string, error: string}) => void} [callFailed]  a Studio call's error (machines.staleLinkRestart)
 * @property {(machine: string) => boolean} [linkStale]  the machine waits for its link to restart: test copies pass it over (machines.staleLinkRestart)
 * @property {(machine: string) => {method: string, at: string}|null} [hostUnanswered]  its app let a request time out and has not answered one since: test copies pass it over (DEVICES_UNANSWERED_SKIPS_PLAYTESTS)
 * @property {(machine: string) => {version: string}|null} [hostUpdating]  its app waits for its playtests to end to install this update: nothing new goes there (DEVICES_UPDATES_WAIT_FOR_TESTS)
 * @property {(machine: string) => boolean} [overloaded]  its processor or memory stays full (features/deviceLoad): picks put it after the machines in the same place
 * @property {(machine: string) => {why: string, when: string, checking?: boolean}|null} [outOfPool]  it failed too often in a row and takes no playtests until a trial passes there (playtests.takeOutFailingMachines)
 * @property {(targetStudioId: string, tool?: string, args?: Record<string, *>) => void} [touch]  test copies' idle clock; after the call, the tool and its arguments (TEST_COPIES_FLAG_UNPLAYED)
 * @property {(tool: string, result: ToolResult, args: Record<string, *>) => ToolResult} [saveImages]  saves every returned image on the hub
 * @property {(call: {tool: string, session?: string, progress?: (text: string) => void, signal?: AbortSignal}) => import('./callerFiles.js').CallFiles} [files]  the files of one call (callerFiles.js)
 * @property {{started: (t: StudioRef) => void, collect: (t: StudioRef, r: ToolResult) => Promise<ToolResult>, takeStoppedByPlay: (fullId: string) => ToolResult|null, beforeStart?: (t: StudioRef) => Promise<void>, startFailed?: (t: StudioRef) => void}} [recordings]
 * @property {() => string[]} [playtestsRunning]  the playtests going now, for a pending update (updateHold)
 * @property {() => string[]} [updateNotes]  what a restart now would cut, never waited for (APP_UPDATE_NAMES_SYNCS_IN_PLAY)
 * @property {(ticket: string) => boolean} [turnTicket]  a Play turn's ticket is in line or holds the turn (wait_for_playtest)
 * @property {() => void} [updateHeld]  an update started waiting (holdForUpdate): run_playtest gives no copy to runs still in line
 */

// Studio's own names for these tools and fields (protocol, not policy).
const LIST_TOOL = 'list_roblox_studios';
const CAPTURE_TOOL = 'video_capture';
const LUAU_TOOL = 'execute_luau'; // not-a-rule: the Studio tool's name
const SCREEN_CAPTURE_TOOL = 'screen_capture'; // not-a-rule: the Studio tool's name
const SKILL_TOOLS = /** @type {const} */ ([['list_roblox_skills', TOOLS_SKILLS_LIST_DESCRIPTION], ['get_roblox_skill', TOOLS_SKILLS_GET_DESCRIPTION]]);
const ALWAYS_LOAD = 'anthropic/alwaysLoad';
/** A whole target_studio_id: '<machine>:<studio id>' (machines/rename.js moves the same shape). */
const STUDIO_ID = /^([A-Za-z0-9_-]+):(\S+)$/; // not-a-rule: the shape of a target_studio_id
/** A run_playtest call with a non-empty string arg: it starts nothing. @param {string} name @param {Record<string, *>} args @param {string} key */
const only = (name, args, key) => name === 'run_playtest' && typeof args?.[key] === 'string' && args[key].trim() !== '';
/**
 * A call that only collects a background run's answer (APP_UPDATE_LETS_COLLECTS_THROUGH) or ends one of the caller's
 * runs (APP_UPDATE_LETS_CANCELS_THROUGH): a pending update neither turns it away nor waits for it.
 * @param {string} name @param {Record<string, *>} args
 */
// playtest_result reads (or, with cancel, ends) a run as run_playtest's result_of and cancel do (their old names);
// open_test_copy with a ticket collects the copy it already asked for (or, with release, gives up its place).
const ticketed = (/** @type {string} */ name, /** @type {Record<string, *>} */ args) => name === 'open_test_copy' && args?.ticket != null && String(args.ticket).trim() !== '';
const reads = (name, args) => (name === 'playtest_result' && args?.cancel !== true) || (ticketed(name, args) && args.release !== true);
const ends = (name, args) => (name === 'playtest_result' && args?.cancel === true) || (ticketed(name, args) && args.release === true);
const collects = (name, args) => (APP_UPDATE_LETS_COLLECTS_THROUGH && (only(name, args, 'result_of') || reads(name, args))) || (APP_UPDATE_LETS_CANCELS_THROUGH && (only(name, args, 'cancel') || ends(name, args)));

/**
 * The fields a per-machine row starts with, in this order (the test-copy pick, /api/devices-map, device health):
 * spread it, then add the row's own fields.
 * @param {Pick<Backend, 'id'|'label'|'enabled'|'state'>} b
 */
export const machineBasics = (b) => ({ id: b.id, label: b.label, enabled: b.enabled, state: b.state });

/**
 * machineBasics with the id as `name`, for the rows that say name (the app's tray, the agents' instructions).
 * @param {Pick<Backend, 'id'|'label'|'enabled'|'state'>} b
 */
export const machineNamed = (b) => ({ name: b.id, label: b.label, enabled: b.enabled, state: b.state });

/** A path that can't be used, as gateway tools answer a mistake. @param {FileProblem} e @returns {ToolResult} */
const fileProblem = (e) => { const value = { ok: false, error: e.message, fault: e.fault }; return { ...textResult(JSON.stringify(value), true), structuredContent: value }; };

export class Router {
  /**
   * @param {{rules: Registry, activity: Activity, backends: Backend[], mode?: 'observe'|'full', clients?: Clients, now?: () => number}} o
   *   mode: what the gateway may do; GATEWAY_MODE (observe until the cut-over) unless a test or dev run passes its own
   *   clients: the connected MCP clients and their calls in flight (clients.js); a fresh list unless given
   */
  constructor({ rules, activity, backends, mode = GATEWAY_MODE, clients = new Clients(), now = Date.now }) {
    this.now = now;
    /** @type {{by: string, since: number, drain?: boolean, latest: number}|null} an update waiting for playtests to end (APP_UPDATE_WAITS_FOR_PLAYTESTS; drain: APP_UPDATE_DRAIN; latest: the latest it may still be waiting) */
    this.pendingUpdate = null;
    /** @type {Map<string, {tool: string, intent?: string, session?: string, since: number, seenAt: number}>} calls a pending update holds, by session, request id and tool (APP_UPDATE_LISTS_HELD_CALLS) */
    this.heldCallsSeen = new Map();
    this.rules = rules;
    this.activity = activity;
    /** @type {Clients} who is connected, and every call in flight (activeCalls) */
    this.clients = clients;
    /** @type {'observe'|'full'} observe forwards read-only tools only (GATEWAY_MODE) */
    this.mode = mode;
    /** @type {Map<string, Backend>} in machine-file order */
    this.backends = new Map(backends.map((b) => [b.id, b]));
    /** @type {Set<string>} machines whose MCP server is being pinged after a timeout */
    this.checking = new Set();
    /** @type {Map<string, FeatureTool>} the gateway's own tools, by name */
    this.features = new Map();
    /** @type {RouterHooks} */
    this.hooks = {};
  }

  /**
   * Registers feature tools and hooks (src/core/gateway.js does this once).
   * @param {{tools?: FeatureTool[], hooks?: RouterHooks}} o
   */
  use({ tools = [], hooks = {} }) {
    for (const tool of tools) {
      if (this.features.has(tool.name)) throw new Error(`tool '${tool.name}' is registered by two features`);
      if (tool.extendsStudioTool && typeof tool.describe !== 'function') throw new Error(`tool '${tool.name}' extends a Studio tool but has no describe()`);
      this.features.set(tool.name, tool);
    }
    Object.assign(this.hooks, hooks);
  }

  /**
   * The machine a name means: its id; with any, also the machine an old id of it names (machines/rename.js), for a caller
   * its token proves (a Studio plugin or paired app installed before the rename) and for the refusal that names the new
   * id. An agent's call naming an old id is refused (MACHINES_OLD_ID_REFUSED), never routed.
   * @param {*} name @param {{any?: boolean}} [o] @returns {{id: string, alias: string|null}|null}
   */
  resolveMachine(name, { any = false } = {}) {
    const n = typeof name === 'string' ? name.trim() : '';
    if (!n) return null;
    if (this.backends.has(n)) return { id: n, alias: null };
    const f = any ? formerId(this.backends.values(), n) : null;
    return f ? { id: f.id, alias: n } : null;
  }

  /**
   * The first machine an agent's arguments name by an old id (MACHINES_OLD_ID_REFUSED): `machine`, or an argument that is
   * a whole target_studio_id ('<old>:<studio>'). null when none does.
   * @param {Record<string, *>} args @returns {{old: string, id: string}|null}
   */
  #oldIdIn(args) {
    for (const [k, v] of Object.entries(args)) {
      if (typeof v !== 'string') continue;
      const name = k === 'machine' ? v.trim() : STUDIO_ID.exec(v)?.[1];
      const r = name ? this.resolveMachine(name, { any: true }) : null;
      if (r?.alias) return { old: r.alias, id: r.id };
    }
    return null;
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

  /** Enabled machines whose Mode takes agents' test copies and playtests (machines.mode Playtests or Both), in machine order. @returns {string[]} */
  playtestMachines() {
    return this.enabled().filter((b) => playtestsHere(this.rules, b.id)).map((b) => b.id);
  }

  /** Enabled machines agents' open_place may open a Studio on (studio.launch.agentsMayOpen, Mode not Off), in machine order. @returns {string[]} */
  openPlaceMachines() {
    return this.enabled().filter((b) => openPlaceHere(this.rules, b.id)).map((b) => b.id);
  }

  /**
   * Whether agents playtest on this machine (its Mode is Playtests or Both, machines.mode, which replaced "Playtests
   * here", playtests.allowed): the hub like any machine; none, nowhere. wait_for_playtest picks
   * Studios only here, and list_roblox_studios marks the rest autoPick: false.
   * @param {string} machine
   */
  playtestsHere(machine) {
    return this.playtestMachines().includes(machine);
  }

  /**
   * Whether a machine lists the tool playtests need (PLAYTESTS_MACHINE_NEEDS_TOOL); null when it lists no tools at all.
   * @param {string} machine @returns {boolean|null}
   */
  studioToolsListed(machine) {
    const tools = /** @type {{name: string}[]} */ (this.backends.get(machine)?.tools ?? []);
    return tools.length ? tools.some((t) => t.name === PLAYTESTS_MACHINE_NEEDS_TOOL) : null;
  }

  /** Whether a machine is overloaded now (health.overload.*); one that has not said how busy it is, is not. @param {string} machine */
  overloaded(machine) {
    return this.hooks.overloaded?.(machine) === true;
  }

  /**
   * Where a test copy may go, best first (see playtestPick.js). The caller
   * supplies what the router does not track: open copies, queue lengths and
   * sign-in state per machine.
   * @param {{asked?: string|null, state?: Record<string, Partial<Pick<PickMachine, 'copies'|'queue'|'signIn'>>>, trial?: boolean}} [o]
   *   trial: for the trial that brings a machine back into the pool: being out of it does not count
   */
  pickPlaytestMachines({ asked, state = {}, trial = false } = {}) {
    const machines = [...this.backends.values()].map((b) => ({ ...machineBasics(b), studioTools: this.studioToolsListed(b.id), overloaded: this.overloaded(b.id), linkStale: this.hooks.linkStale?.(b.id) === true, unanswered: this.hooks.hostUnanswered?.(b.id) ?? null, updating: this.hooks.hostUpdating?.(b.id) ?? null, outOfPool: trial ? null : this.hooks.outOfPool?.(b.id) ?? null, ...state[b.id] }));
    return pickPlaytestMachines({ rules: this.rules, machines, hub: this.hub(), asked });
  }

  // ------------------------------------------------------------ a pending update

  /**
   * collects(), and wait_for_playtest with the ticket of a turn it already waits for or holds: turned away, the ticket
   * would run out unasked (PLAYTESTS_QUEUE_WAITING_TTL_MS). One the queue does not know starts a new wait, and is held.
   * @param {string} name @param {Record<string, *>} args
   */
  #collects(name, args) {
    if (collects(name, args)) return true;
    const ticket = name === 'wait_for_playtest' && args?.ticket != null ? String(args.ticket).trim() : '';
    return ticket !== '' && APP_UPDATE_LETS_COLLECTS_THROUGH && (args.release === true || this.hooks.turnTicket?.(ticket) === true);
  }

  /**
   * An update is waiting to stop the app (npm run update, APP_UPDATE_WAITS_FOR_PLAYTESTS): new playtests are turned
   * away until it goes, it is cancelled, or APP_UPDATE_PENDING_TTL_MS passes. by: who asked, for Activity. drain
   * (APP_UPDATE_DRAIN): the playtests that have a copy get longer to end. Runs still in line for one stay there either
   * way, and go on in the next gateway (PLAYTESTS_SCRIPTED_KEPT_FORMAT).
   * @param {string} by @param {{drain?: boolean}} [o]
   */
  holdForUpdate(by, { drain = false } = {}) {
    // Told again (npm run update re-tells a long hold, and a drain that ran out turns into the normal hold): the same
    // update, so its latest end stays.
    const was = this.updateHold() ? this.pendingUpdate : null;
    const held = APP_UPDATE_DRAIN && drain === true;
    const latest = was?.latest ?? this.now() + (held ? APP_UPDATE_DRAIN_WAIT_MAX_MS : 0) + APP_UPDATE_WAIT_MAX_MS;
    this.pendingUpdate = { by: String(by || 'npm run update'), since: this.now(), drain: held, latest };
    this.activity.event({ type: 'update', message: this.pendingUpdate.drain
      ? `An update is waiting for playtests to end; new ones, and the ones still in line, are held for the new gateway; the ones going get longer to end (${this.pendingUpdate.by})`
      : `An update is waiting for playtests to end; new ones, and the ones still in line, are held for the new gateway (${this.pendingUpdate.by})` });
    this.hooks.updateHeld?.();
    return this.updateHold();
  }

  /** The update stopped waiting without stopping the app (gave up, or failed): playtests may start again. */
  releaseUpdateHold() {
    const was = this.updateHold();
    this.pendingUpdate = null;
    this.heldCallsSeen.clear();
    if (was) this.activity.event({ type: 'update', message: `The update stopped waiting; playtests can start again (${was.by})` });
    return null;
  }

  /**
   * The update waiting now, with what it waits for (playtest calls in flight and playtests going, those still in line left out; empty:
   * it may stop the app), or null (none, or it outlived APP_UPDATE_PENDING_TTL_MS). drain: APP_UPDATE_DRAIN.
   * notes: what the restart would cut but the update does not wait for (APP_UPDATE_NAMES_SYNCS_IN_PLAY).
   * @returns {{by: string, since: string, drain: boolean, waitingFor: string[], notes: string[]}|null}
   */
  updateHold({ excluding = null } = /** @type {{excluding?: {tool: string, intent?: string}|null}} */ ({})) {
    const p = this.pendingUpdate;
    if (!p || !APP_UPDATE_WAITS_FOR_PLAYTESTS) return null;
    if (this.now() - p.since > APP_UPDATE_PENDING_TTL_MS) { this.pendingUpdate = null; return null; }
    // Each named for a person: the tool and its intent (or the playtest's label) and since when.
    const held = this.activeCalls().filter((c) => APP_UPDATE_HOLDS_TOOLS.includes(c.tool) && !c.collect);
    // The call being turned away is in flight too: it is not something the update waits for.
    const self = excluding ? held.findLastIndex((c) => c.tool === excluding.tool && (c.intent ?? '') === (excluding.intent ?? '')) : -1;
    if (self >= 0) held.splice(self, 1);
    const calls = held.map((c) => {
      const intent = c.intent ? `: ${String(c.intent).length > APP_UPDATE_HOLDS_INTENT_CHARS ? `${String(c.intent).slice(0, APP_UPDATE_HOLDS_INTENT_CHARS)}…` : c.intent}` : '';
      return `${c.tool}${intent}${c.startedAt ? ` (started ${clock(c.startedAt)})` : ''}`;
    });
    const waitingFor = [...calls, ...(this.hooks.playtestsRunning?.() ?? [])];
    return { by: p.by, since: new Date(p.since).toISOString(), drain: p.drain === true, waitingFor, notes: this.hooks.updateNotes?.() ?? [] };
  }

  /**
   * The first tool call in an MCP request that a pending update holds (APP_UPDATE_HOLDS_TOOLS; collects and cancels go
   * through), or null. The HTTP endpoint (server.js) and the device link (agentEndpoint.js handleLink) answer such a
   * request "not run, held for the update" (NETWORK_DRAINING_UPDATE) before it reaches any tool, so the doorway or the
   * paired machine's app holds it and runs it on the next gateway (APP_UPDATE_QUEUES_HELD_CALLS).
   * @param {*} body a JSON-RPC message or batch
   * @returns {{tool: string, since: string}|null}
   */
  heldByUpdate(body, { session } = /** @type {{session?: string}} */ ({})) {
    if (!APP_UPDATE_QUEUES_HELD_CALLS || !this.pendingUpdate) return null;
    for (const m of Array.isArray(body) ? body : [body]) {
      if (!m || typeof m !== 'object' || m.method !== 'tools/call') continue;
      const name = String(m.params?.name ?? '');
      const args = m.params?.arguments && typeof m.params.arguments === 'object' ? m.params.arguments : {};
      if (!APP_UPDATE_HOLDS_TOOLS.includes(name) || this.#collects(name, args)) continue;
      const hold = this.updateHold();
      if (hold) { this.#noteHeld(session, m.id, name, args); return { tool: name, since: clock(hold.since) }; }
    }
    return null;
  }

  /**
   * A held call was asked again: the Studio it names is in use, and it is listed (APP_UPDATE_LISTS_HELD_CALLS) until it stops being asked.
   * @param {string|undefined} session @param {*} id the request's JSON-RPC id @param {string} tool @param {Record<string, *>} args
   */
  #noteHeld(session, id, tool, args) {
    // Its agent waits to play this copy and cannot use it meanwhile: the wait is use of it, or the idle sweep
    // (testCopies.idleCloseMinutes) closes it, with what was made in it, before the update is done.
    const target = typeof args.target_studio_id === 'string' && args.target_studio_id.includes(':') ? args.target_studio_id : null;
    if (target) this.#hook(() => this.hooks.touch?.(target));
    if (!APP_UPDATE_LISTS_HELD_CALLS) return;
    const key = `${session ?? ''}|${JSON.stringify(id ?? null)}|${tool}`;
    const at = this.now();
    const was = this.heldCallsSeen.get(key);
    this.heldCallsSeen.set(key, { tool, ...(typeof args.intent === 'string' ? { intent: args.intent } : {}), ...(session ? { session } : {}), since: was?.since ?? at, seenAt: at });
  }

  /**
   * Every call a pending update holds now (APP_UPDATE_LISTS_HELD_CALLS), as activeCalls lists calls: tool, intent,
   * client, since when (startedAt), and its state ("held for update until <time> at the latest"). Never counted as
   * something the update waits for (they have not run).
   * @returns {{tool: string, intent?: string, client: string|null, startedAt: string, durationMs: number, held: true, state: string}[]}
   */
  heldCalls() {
    const hold = APP_UPDATE_LISTS_HELD_CALLS ? this.updateHold() : null;
    if (!hold) { this.heldCallsSeen.clear(); return []; }
    const at = this.now();
    const until = clock(/** @type {{latest: number}} */ (this.pendingUpdate).latest);
    const out = [];
    for (const [key, c] of this.heldCallsSeen) {
      if (at - c.seenAt > APP_UPDATE_HELD_CALL_SEEN_MS) { this.heldCallsSeen.delete(key); continue; }
      out.push({
        tool: c.tool, ...(c.intent ? { intent: c.intent } : {}), client: this.clients.nameOf(c.session), startedAt: new Date(c.since).toISOString(),
        durationMs: at - c.since, held: /** @type {const} */ (true), state: fill(APP_UPDATE_HELD_CALL_STATE_TEXT, { until }),
      });
    }
    return out;
  }

  /** What a call turned away by a pending update is told: since when, and what it waits for. @param {string} tool @param {{since: string, waitingFor: string[]}} hold */
  #holdText(tool, hold) {
    const n = hold.waitingFor.length;
    const shown = hold.waitingFor.slice(0, APP_UPDATE_HOLDS_LIST_MAX);
    const more = n - shown.length;
    return fill(APP_UPDATE_HOLDS_TOOLS_TEXT, {
      tool, since: clock(hold.since), count: n === 1 ? '1 run' : `${n} runs`,
      runs: n ? `${shown.join('; ')}${more ? `; and ${more} more` : ''}` : 'nothing now (it stops in a moment)',
    });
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
      const offering = this.enabled().filter((b) => b.tools.length);
      // The gateway's own tools (use) exist whatever the Studios offer.
      if (!this.features.has(tool) && offering.length && !offering.some((b) => b.tools.some((x) => x.name === tool))) {
        this.#refuse({ constant: 'agentText.AGENT_TEXT_REFUSALS_NO_SUCH_TOOL', summary: `Refused '${tool}': there is no such tool`, agentText: AGENT_TEXT_REFUSALS_NO_SUCH_TOOL, detail: { tool } });
      }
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
        summary: backend ? `Refused '${tool}' on ${fullId}: machine '${machine}' is turned off` : `Refused '${tool}' on ${fullId}: no machine is named '${machine}'${this.#wasNamed(machine)}`,
        detail: { tool, machine, target: fullId, known: Boolean(backend) },
      });
    }
    return { fullId, machine, studioId, backend };
  }

  /** ' (it was renamed to <id>)' for an old id (MACHINES_OLD_ID_REFUSED), else ''. @param {string} name */
  #wasNamed(name) {
    const r = this.resolveMachine(name, { any: true });
    return r?.alias ? ` (it was renamed to '${r.id}'; use that)` : '';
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
   * fixed in code the constant's 'area.NAME'. A gateway tool's own per-call
   * limit (forward's timeoutMs) wins, capped at HEALTH_FORWARD_TIMEOUT_MAX_MS.
   * askedSeconds: the call's own timeout argument, which may lengthen the
   * usual limit of a tool in HEALTH_ASKED_TIMEOUT_TOOLS, never shorten it.
   * @param {string} tool @param {string} machine @param {{timeoutMs?: number, timeoutRule?: string, askedSeconds?: *}} [own]
   * @returns {{ms: number, rule: string}}
   */
  timeoutFor(tool, machine, own = {}) {
    const asked = Number(own.timeoutMs);
    if (own.timeoutMs !== undefined && Number.isFinite(asked) && asked > 0) {
      if (asked > HEALTH_FORWARD_TIMEOUT_MAX_MS) return { ms: HEALTH_FORWARD_TIMEOUT_MAX_MS, rule: 'health.HEALTH_FORWARD_TIMEOUT_MAX_MS' };
      return { ms: asked, rule: own.timeoutRule || `the per-call limit '${tool}' was sent with` };
    }
    const ctx = { machine };
    const pick = (/** @type {string} */ rule) => ({ ms: /** @type {number} */ (this.rules.get(rule, ctx)), rule });
    if (tool === LIST_TOOL) return { ms: HEALTH_LIST_TIMEOUT_MS, rule: 'health.HEALTH_LIST_TIMEOUT_MS' };
    if (HEALTH_LONG_RUNNING_TOOLS.includes(tool)) return { ms: HEALTH_LONG_CALL_TIMEOUT_MS, rule: 'health.HEALTH_LONG_CALL_TIMEOUT_MS' };
    if (PLAYTESTS_TRANSITION_TOOLS.includes(tool)) return { ms: PLAYTESTS_TRANSITION_TIMEOUT_MS, rule: 'playtests.PLAYTESTS_TRANSITION_TIMEOUT_MS' };
    if (HEALTH_PROBE_TOOLS.includes(tool)) return pick('health.probeTimeoutMs');
    const usual = pick('health.callTimeoutMs');
    const wanted = HEALTH_ASKED_TIMEOUT_TOOLS.includes(tool) ? Number(own.askedSeconds) * 1000 + HEALTH_ASKED_TIMEOUT_MARGIN_MS : NaN;
    if (!(wanted > usual.ms)) return usual;
    return { ms: Math.max(usual.ms, Math.min(wanted, HEALTH_FORWARD_TIMEOUT_MAX_MS)), rule: 'health.HEALTH_ASKED_TIMEOUT_TOOLS' };
  }

  // ------------------------------------------------------------------ the tool catalog

  /**
   * The tools agents may not call, as the router and the Settings tools grid
   * (GET /api/tools) both read them: everywhere is the global value (a tool
   * turned off there is off on every machine, as in v2); here adds what the
   * machine's own value turns off. A machine can turn more tools off, never
   * one back on.
   * @param {string} [machine] @returns {{everywhere: string[], here: string[]}}
   */
  toolsOff(machine) {
    const everywhere = /** @type {string[]} */ (this.rules.get('tools.disabled'));
    const own = machine ? /** @type {string[]} */ (this.rules.get('tools.disabled', { machine })) : [];
    return { everywhere: [...everywhere], here: [...new Set([...everywhere, ...own])] };
  }

  /** Tools turned off on one machine: off everywhere, or by its own value (toolsOff). @param {string} machine @returns {Set<string>} */
  #offOn(machine) {
    return new Set(this.toolsOff(machine).here);
  }

  /**
   * Every machine's tools merged into the one catalog agents see.
   * @param {{agent?: CallCtx['agent']}} [o] agent: one with powers sees their tools too @returns {Tool[]}
   */
  tools({ agent } = {}) {
    const powers = agent && !('unknown' in agent) && !agent.paused ? agent.powers : [];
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

    // A feature tool that extends a Studio tool: the Studio's definition with
    // the gateway's additions, then the usual target_studio_id changes below.
    for (const ft of this.features.values()) {
      if (!ft.extendsStudioTool || ft.hidden || !ft.describe) continue;
      const studioTool = merged.get(ft.name);
      if (studioTool) merged.set(ft.name, { ...ft.describe(studioTool), name: ft.name });
    }
    // The gateway's own tools declare their own schemas and replace a Studio tool of the same name.
    /** @type {Map<string, Tool>} */
    const own = new Map();
    for (const ft of this.features.values()) {
      if (ft.extendsStudioTool || ft.hidden || (ft.access && !powers.includes(ft.access))) continue;
      own.set(ft.name, { name: ft.name, description: ft.description, inputSchema: structuredClone(ft.inputSchema ?? { type: 'object' }) });
    }

    const listTool = own.has(LIST_TOOL) ? undefined : merged.get(LIST_TOOL);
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
    // video_capture says its files come back to the hub, while the recordings hook copies them there.
    const captureTool = this.hooks.recordings ? merged.get(CAPTURE_TOOL) : undefined;
    if (captureTool) captureTool.description = `${captureTool.description ?? ''}\n${TOOLS_VIDEO_CAPTURE_DESCRIPTION_SUFFIX}`.trim();
    // screen_capture leaves out BillboardGuis; machine_screenshot shows them (TOOLS_SCREEN_CAPTURE_DESCRIPTION_SUFFIX).
    const shotTool = merged.get(SCREEN_CAPTURE_TOOL);
    if (shotTool) shotTool.description = `${shotTool.description ?? ''}\n${TOOLS_SCREEN_CAPTURE_DESCRIPTION_SUFFIX}`.trim();
    if (TOOLS_REQUIRE_TARGET_STUDIO_ID) {
      const description = fill(TOOLS_REQUIRE_TARGET_STUDIO_ID_TEXT, { hubName: this.hubName() });
      for (const [name, tool] of merged) {
        if (name === LIST_TOOL || own.has(name)) continue;
        const schema = tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object' };
        schema.type ||= 'object';
        schema.properties ||= {};
        // The gateway fills Studio's studio_id from target_studio_id.
        if (schema.properties.studio_id) {
          delete schema.properties.studio_id;
          if (Array.isArray(schema.required)) schema.required = schema.required.filter((/** @type {string} */ x) => x !== 'studio_id');
        }
        schema.properties.target_studio_id = { type: 'string', description };
        const required = Array.isArray(schema.required) ? schema.required.filter((/** @type {string} */ x) => x !== 'target_studio_id') : [];
        schema.required = TOOLS_ANY_STUDIO.includes(name) ? required : [...required, 'target_studio_id'];
        tool.inputSchema = schema;
      }
    }

    const globalOff = new Set([...r.get('tools.disabled'), ...TOOLS_SHADOWED]);
    /** @param {Tool} tool */
    const studioListed = (tool) => {
      const providers = sources.filter((b) => b.tools.some((x) => x.name === tool.name));
      const off = providers.filter((b) => this.#offOn(b.id).has(tool.name)).length;
      if (!providers.length || !off) return true;
      return TOOLS_HIDE_ONLY_WHEN_OFF_EVERYWHERE ? off < providers.length : false;
    };
    /** @type {Tool[]} */
    const listed = [];
    for (const [name, tool] of merged) {
      const mine = own.get(name);
      if (mine) { listed.push(mine); own.delete(name); continue; }
      if (studioListed(tool)) listed.push(tool);
    }
    listed.push(...own.values());
    return listed.filter((tool) => !globalOff.has(tool.name)).map((tool) => this.#withIntent(tool)); // TOOLS_INTENT_REQUIRED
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
   * Decision's text, naming the rule. While it runs it is one of
   * activeCalls(); its Activity entry carries the client's name.
   * @param {string} name @param {Record<string, *>} [rawArgs]
   * @param {{session?: string, agent?: CallCtx['agent'], progress?: (text: string) => void, push?: (text: string) => void, signal?: AbortSignal}} [o] session: the MCP session it came in (server.js), naming the client;
   *   progress: what a long call is doing, for its keep-alive (agentEndpoint.js, NETWORK_MCP_KEEPALIVE_MS)
   * @returns {Promise<ToolResult>}
   */
  async call(name, rawArgs = {}, { session, agent, progress, push, signal } = {}) {
    // The intent is for History only; no machine or Studio sees it.
    const { intent, ...given } = rawArgs ?? {};
    // A machine's old id stops working when it is renamed: refused with the new one, never routed (MACHINES_OLD_ID_REFUSED).
    const old = MACHINES_OLD_ID_REFUSED ? this.#oldIdIn(given) : null;
    if (old) return textResult(fill(AGENT_TEXT_MACHINE_RENAMED, old), true);
    const args = given;
    const target = typeof args.target_studio_id === 'string' && args.target_studio_id.includes(':') ? args.target_studio_id : null;
    const handle = this.clients.begin(session, name, { ...(typeof intent === 'string' && intent ? { intent } : {}), ...(target ? { target } : {}), ...(this.#collects(name, args) ? { collect: true } : {}) });
    const files = this.hooks.files?.({ tool: name, ...(session ? { session } : {}), ...(progress ? { progress } : {}), ...(signal ? { signal } : {}) });
    const work = () => this.#run(name, rawArgs ?? {}, args, intent, target, session, { agent, progress, push, signal, files });
    try {
      return await (files ? files.run(work) : work());
    } finally {
      files?.end();
      this.clients.end(handle);
    }
  }

  /** Every tool call in flight, with its client's name. */
  activeCalls() {
    return this.clients.activeCalls();
  }

  /**
   * One call's work for call(): hooks, the call, saved images, the Activity entry.
   * @param {string} name @param {Record<string, *>} raw @param {Record<string, *>} args @param {*} intent
   * @param {string|null} target @param {string|undefined} session
   * @param {{agent?: CallCtx['agent'], progress?: (text: string) => void, push?: (text: string) => void, signal?: AbortSignal, files?: CallCtx['files']}} live whom its key names, the call's stream (keepAlive.js) and cancel signal
   * @returns {Promise<ToolResult>}
   */
  async #run(name, raw, args, intent, target, session, { agent, progress, push, signal, files }) {
    const startedAt = Date.now();
    // Every call naming a test copy resets its idle clock, before and after (TEST_COPIES_TOUCH_ON_EVERY_CALL).
    if (target) this.#hook(() => this.hooks.touch?.(target));
    /** @type {ToolResult} */
    let result;
    try {
      result = await this.#call(name, args, { ...(typeof intent === 'string' ? { intent } : {}), rawArgs: raw, ...(session ? { session } : {}), ...(agent ? { agent } : {}), ...(progress ? { progress } : {}), ...(push ? { push } : {}), ...(signal ? { signal } : {}), ...(files ? { files } : {}) });
    } catch (e) {
      result = e instanceof RuleRefusal
        ? markFault(textResult(e.message, true), refusalFault(e.decision, e.message))
        : e instanceof FileProblem ? markFault(fileProblem(e), e.fault)
          : markFault(textResult(`Gateway could not run '${name}': ${errorText(e)}`, true), 'gateway');
    }
    // TOOLS_FAULTS: whose fault a failure was, read before saveImages may hand back a new result object.
    const fault = faultOf(result);
    if (target) this.#hook(() => this.hooks.touch?.(target, name, args));
    // Every image a tool returns is saved on the hub and the result says where (IMAGES_SAVE_ALL).
    if (this.hooks.saveImages) {
      const plain = result;
      result = this.#hook(() => this.hooks.saveImages?.(name, plain, args)) ?? plain;
    }
    // An agent on a paired PC gets the files on its own disk (docs/EVERY-PC.md).
    if (files?.device) result = await files.deliver(result);
    const machine = this.#machineOf(target);
    // An agent with a key goes by its own name, whatever program it runs in.
    const client = agent && !('unknown' in agent) ? agent.name : this.clients.nameOf(session);
    // A call from an agent on a paired device names that device (Activity's Who: "<client> · <device label>").
    const via = this.clients.deviceOf(session);
    // Who called, as the MCP connection says: the session id the call carried and its initialize's clientInfo name and version.
    const who = this.clients.identityOf(session);
    this.activity.event({
      type: 'call', tool: name, ...(client ? { client } : {}), ...(via ? { via } : {}),
      ...(session ? { session } : {}), ...(who?.name ? { clientName: who.name } : {}), ...(who?.version ? { clientVersion: who.version } : {}), ...(machine ? { machine, studio: target } : {}), ...(typeof intent === 'string' && intent ? { intent } : {}),
      ms: Date.now() - startedAt, isError: Boolean(result?.isError), fault,
      // DATA_HISTORY_ERROR_CHARS: the start of a failure's text; run_playtest's verdict (passed, failed, untested, refused).
      ...(result?.isError ? { error: textOf(result).slice(0, DATA_HISTORY_ERROR_CHARS) } : {}),
      ...(typeof result?.structuredContent?.verdict === 'string' ? { verdict: result.structuredContent.verdict } : {}),
      message: `${name}${target ? ` on ${target}` : ''}${result?.isError ? ' (error)' : ''}`,
    });
    return result;
  }

  /** Runs a feature hook; a hook's own failure never fails the call. @template T @param {() => T} fn @returns {T|undefined} */
  #hook(fn) {
    try { return fn(); } catch { return undefined; }
  }

  /**
   * Sends one Studio call the way agents' Studio tools are forwarded (the
   * target's checks, the time limit, the breaker, the playtest hints), for
   * feature tools that extend a Studio tool. Never re-enters a feature tool.
   * A refusal comes back as an error result.
   * @param {string} name @param {Record<string, *>} args with target_studio_id
   * @param {ForwardOptions} [o] capture: false skips the recording hooks; timeoutMs: this call's own limit (capped)
   * @returns {Promise<ToolResult>}
   */
  async forward(name, args, { capture = true, timeoutMs, timeoutRule, internal = false } = {}) {
    try {
      return await this.#forward(name, args, { capture, internal, ...(timeoutMs !== undefined ? { timeoutMs } : {}), ...(timeoutRule ? { timeoutRule } : {}) });
    } catch (e) {
      if (e instanceof RuleRefusal) return markFault(textResult(e.message, true), refusalFault(e.decision, e.message));
      return markFault(textResult(`Gateway could not run '${name}': ${errorText(e)}`, true), 'gateway');
    }
  }

  /** @param {string} name @param {Record<string, *>} args @param {Omit<CallCtx, 'forward'>} callCtx @returns {Promise<ToolResult>} */
  async #call(name, args, callCtx) {
    const r = this.rules;
    // TOOLS_MACHINE_ARGUMENT: open_place and open_test_copy name their machine in `machine`.
    const named = TOOLS_MACHINE_ARGUMENT.includes(name) && typeof args.machine === 'string' && this.backends.has(args.machine.trim()) ? args.machine.trim() : undefined;
    const machine = this.#machineOf(args.target_studio_id) ?? named;
    const studio = machine && !named ? String(args.target_studio_id) : undefined;
    const tool = name;
    if (TOOLS_SHADOWED.includes(name)) {
      this.#refuse({ constant: 'tools.TOOLS_SHADOWED', machine, studio, summary: `Refused '${name}': replaced by the gateway's own tool`, agentText: AGENT_TEXT_REFUSALS_TOOL_DISABLED, detail: { tool } });
    }
    if (r.get('tools.disabled').includes(name)) {
      this.#refuse({ rule: 'tools.disabled', machine, studio, summary: `Refused '${name}': turned off`, agentText: AGENT_TEXT_REFUSALS_TOOL_DISABLED, detail: { tool } });
    }
    if (APP_UPDATE_HOLDS_TOOLS.includes(name) && !this.#collects(name, args)) {
      const hold = this.updateHold({ excluding: { tool: name, intent: typeof callCtx.intent === 'string' ? callCtx.intent : undefined } });
      if (hold) this.#refuse({ constant: 'app.APP_UPDATE_WAITS_FOR_PLAYTESTS', machine, studio, summary: `Turned away '${name}': an update is waiting for playtests to end`, agentText: this.#holdText(name, hold), detail: { tool, by: hold.by, waitingFor: hold.waitingFor } });
    }
    const feature = this.features.get(name);
    const readOnly = feature ? feature.readOnly === true : GATEWAY_READ_ONLY_TOOLS.includes(name);
    if (this.mode !== 'full' && !readOnly) {
      this.#refuse({ constant: 'tools.GATEWAY_MODE', machine, studio, summary: `Refused '${name}': observe mode forwards read-only tools only`, detail: { tool } });
    }
    this.hooks.deviceMay?.(name, args, callCtx);
    if (feature) {
      if (machine && this.#offOn(machine).has(name)) {
        const label = this.backends.get(machine)?.label ?? machine;
        this.#refuse({ rule: 'tools.disabled', machine, studio, summary: `Refused '${name}': turned off on '${machine}'`, agentText: AGENT_TEXT_REFUSALS_TOOL_DISABLED_ON_MACHINE, detail: { tool, machine, label } });
      }
      const own = callCtx.files ? await callCtx.files.prepare(args) : args;
      return feature.handler(own, { ...callCtx, forward: (n, a, o) => this.forward(n, a, o) });
    }
    if (name === LIST_TOOL) return this.listStudiosTool(args);
    if (TOOLS_ANY_STUDIO.includes(name) && !machine) args = { ...args, target_studio_id: await this.#anyStudio(name, args.target_studio_id) };
    const send = () => this.#forward(name, args, { capture: true });
    // PLAYTESTS_AGENT_TESTS_TAKE_TURN: the gateway's own Luau goes through forward() and never waits here.
    if (name === LUAU_TOOL && machine && studio && this.hooks.agentLuau) {
      return this.hooks.agentLuau({ fullId: studio.trim(), machine, code: args.code, ...(callCtx.signal ? { signal: callCtx.signal } : {}) }, send);
    }
    return send();
  }

  /**
   * An open Studio for a tool that any of them answers alike (TOOLS_ANY_STUDIO): on the machine named, if one was, else on one
   * that takes agents' places (studio.launch.agentsMayOpen) before any that does not, and the hub's last of each. What was given when there is none. @param {string} tool @param {*} given @returns {Promise<*>}
   */
  async #anyStudio(tool, given) {
    const open = this.openPlaceMachines();
    const order = (/** @type {string} */ m) => (m === String(given ?? '').trim() ? 0 : (open.includes(m) ? 1 : 3) + (m === this.hub() ? 1 : 0)); // not-a-rule: an order
    const { studios } = await this.listStudios();
    const able = studios.map((s) => ({ id: s.target_studio_id, machine: this.#machineOf(s.target_studio_id) ?? '' }))
      .filter((s) => this.backends.get(s.machine)?.tools.some((x) => x.name === tool) && !this.#offOn(s.machine).has(tool));
    return able.sort((a, b) => order(a.machine) - order(b.machine))[0]?.id ?? given;
  }

  /**
   * A Studio tool on the Studio its target_studio_id names.
   * @param {string} name @param {Record<string, *>} args @param {{capture: boolean, internal?: boolean, timeoutMs?: number, timeoutRule?: string}} o @returns {Promise<ToolResult>}
   */
  async #forward(name, args, { capture, internal = false, timeoutMs, timeoutRule }) {
    const tool = name;
    const target = this.target(args.target_studio_id, name);
    const { backend } = target;
    const where = { machine: target.machine, studio: target.fullId };
    if (!backend.tools.some((x) => x.name === name)) {
      this.#refuse({ constant: 'agentText.AGENT_TEXT_REFUSALS_TOOL_NOT_ON_MACHINE', ...where, summary: `Refused '${name}': machine '${target.machine}' does not offer it`, agentText: AGENT_TEXT_REFUSALS_TOOL_NOT_ON_MACHINE, detail: { tool, machine: target.machine, label: backend.label } });
    }
    if (!internal && this.#offOn(target.machine).has(name)) {
      this.#refuse({ rule: 'tools.disabled', ...where, summary: `Refused '${name}': turned off on '${target.machine}'`, agentText: AGENT_TEXT_REFUSALS_TOOL_DISABLED_ON_MACHINE, detail: { tool, machine: target.machine, label: backend.label } });
    }
    const { target_studio_id: _t, ...rest } = args;
    const rec = capture && name === CAPTURE_TOOL ? this.hooks.recordings : undefined;
    const ref = { fullId: target.fullId, machine: target.machine };
    const isCaptureStop = Boolean(rec) && rest.is_start === false;
    if (rec && isCaptureStop) {
      // Play stopping already stopped this recording: its result was kept for this call.
      const kept = rec.takeStoppedByPlay(target.fullId);
      if (kept) return kept;
    }
    // Play starting in another Studio on the machine empties its capture folder (RECORDINGS_HOLD_PLAY_STARTS).
    if (rec && !isCaptureStop) await rec.beforeStart?.(ref);
    let result;
    try {
      result = await this.#callOnTarget(target, name, this.#withStudioId(backend, name, rest, target.studioId), { own: { timeoutMs, timeoutRule } });
    } catch (e) {
      if (rec && !isCaptureStop) rec.startFailed?.(ref);
      throw e;
    }
    if (rec) {
      if (isCaptureStop) result = await rec.collect(ref, result);
      else if (result.isError) rec.startFailed?.(ref);
      else rec.started(ref);
    }
    return result;
  }

  /** Studio takes the Studio per call as studio_id; agents only see target_studio_id. @param {Backend} backend @param {string} name @param {Record<string, *>} args @param {string} studioId */
  #withStudioId(backend, name, args, studioId) {
    const tool = backend.tools.find((x) => x.name === name);
    return tool?.inputSchema?.properties?.studio_id ? { ...args, studio_id: studioId } : args;
  }

  /**
   * Sends one call; if the link to the machine was already gone when it was to be sent (nothing left the hub),
   * restarts it and sends it then, as HEALTH_RETRY_AFTER_TRANSPORT_FAILURE says. A link that broke with the call on
   * its way, a timeout and Studio's own errors are thrown as they are: the call may have run.
   * @param {Backend} backend @param {string} name @param {Record<string, *>} args @param {number} timeoutMs @param {string} [studio]
   */
  async #send(backend, name, args, timeoutMs, studio) {
    const generation = backend.generation;
    try {
      return await backend.call(name, args, timeoutMs);
    } catch (e) {
      // Only a call that certainly never left goes again; a machine that could not be reached (NotConnected) was just tried.
      if (!neverSent(e) || !backend.enabled || !HEALTH_RETRY_AFTER_TRANSPORT_FAILURE) throw e;
      this.activity.decide({
        constant: 'health.HEALTH_RETRY_AFTER_TRANSPORT_FAILURE', action: 'retry', machine: backend.id, studio,
        summary: `Sent '${name}' again: the link to '${backend.id}' was already gone before it was sent (${errorText(e)})`,
        detail: { tool: name, error: errorText(e) },
      });
      if (backend.generation !== generation) await backend.connect();
      else await backend.restart(`link was gone before '${name}'${studio ? ` on ${studio}` : ''}: ${errorText(e)}`);
      return backend.call(name, args, timeoutMs);
    }
  }

  /**
   * @param {Target} target @param {string} name @param {Record<string, *>} args
   * @param {{resent?: boolean, own?: {timeoutMs?: number, timeoutRule?: string}}} [o] own: the sending gateway tool's per-call limit
   * @returns {Promise<ToolResult>}
   */
  async #callOnTarget(target, name, args, { resent = false, own = {} } = {}) {
    const { backend, fullId, machine } = target;
    const limit = this.timeoutFor(name, machine, { ...own, askedSeconds: args?.timeout });
    const send = () => this.#send(backend, name, args, limit.ms, fullId);
    try {
      // playtests.transitionWaitSeconds: a call sent while Play starts or stops in this Studio waits for READY first.
      if (this.hooks.transitionBarrier) await this.hooks.transitionBarrier(fullId, name).catch(() => null);
      // The studios feature's breaker: a quarantined Studio is answered without a send.
      const guard = this.hooks.guardCall;
      let result = /** @type {ToolResult} */ (guard ? await guard({ fullId, machine }, name, limit.ms, send) : await send());
      if (result?.isError) {
        this.#noteFailed(machine, fullId, name, textOf(result));
        // HEALTH_LIST_FROM_MAP: a call to a window no longer open says which one replaced it, or what is open there now.
        const gone = await this.#targetGone(fullId);
        // Studio's own words for it ("No Roblox Studio instances are connected. Ask the user to confirm…") are wrong here, so they go.
        if (gone) result.content = [...(result.content ?? []).filter((c) => !STUDIO_SAYS_GONE.test(c.text ?? '')), { type: 'text', text: gone.text }];
        // TOOLS_FAULT_PATTERNS: Studio's own error answer is the caller's (its code, its arguments) unless it says Studio's.
        const said = faultFromText(textOf(result));
        markFault(result, gone ? 'yours' : said === 'roblox' || said === 'user' ? said : 'yours');
      }
      // Before the agent hears of it, so nothing it does next counts as saved.
      if (name === 'save_place' && this.hooks.placeSaved) await this.hooks.placeSaved(fullId, result).catch(() => {});
      if (this.hooks.decorateResult) result = await this.hooks.decorateResult({ fullId, args, result });
      return result;
    } catch (e) {
      if (e instanceof StudioDisconnected) {
        const d = this.activity.decide({
          constant: 'health.HEALTH_END_CALLS_ON_STUDIO_DISCONNECT', action: 'skip', machine, studio: fullId,
          summary: `Ended '${name}' on ${fullId} at once: Studio MCP on '${machine}' said the Studio disconnected; not resent`,
          agentText: e.message, detail: { tool: name, target: fullId, studioId: e.studioId },
        });
        const gone = await this.#targetGone(fullId);
        return markFault(textResult(gone ? `${d.forAgent()} ${gone.text}` : d.forAgent(), true), 'roblox');
      }
      if (e instanceof NotConnected || !isTimeout(e)) {
        this.#noteFailed(machine, fullId, name, errorText(e));
        const text = fill(linkBroke(e) ? AGENT_TEXT_REFUSALS_LINK_BROKE : AGENT_TEXT_REFUSALS_CALL_FAILED, { target: fullId, machine, label: backend.label, tool: name, error: errorText(e) });
        this.activity.event({ type: 'call-failed', machine, studio: fullId, tool: name, message: text });
        // A window its machine no longer lists was the caller's to stop using (HEALTH_LIST_FROM_MAP).
        const gone = e instanceof NotConnected || linkBroke(e) ? null : await this.#targetGone(fullId);
        if (gone) return markFault(textResult(`${text} ${gone.text}`, true), 'yours');
        // A machine the gateway cannot reach, or a paired one whose link broke, is the gateway's; an error from its Studio MCP server, or that server ending, is Roblox's.
        return markFault(textResult(text, true), e instanceof NotConnected || (linkBroke(e) && backend.remote) ? 'gateway' : 'roblox');
      }
      // Only a machine whose MCP server stopped answering is restarted.
      void this.#checkAfterTimeout(backend, fullId, name);
      if (!resent && !HEALTH_NEVER_RETRY_TIMED_OUT_CALLS) {
        this.activity.decide({
          constant: 'health.HEALTH_NEVER_RETRY_TIMED_OUT_CALLS', action: 'retry', machine, studio: fullId,
          summary: `Resent '${name}' to ${fullId} after it timed out (the rail is off)`, detail: { tool: name, timeoutMs: limit.ms, timeoutRule: limit.rule },
        });
        return this.#callOnTarget(target, name, args, { resent: true, own });
      }
      const transition = PLAYTESTS_TRANSITION_TOOLS.includes(name) && PLAYTESTS_TRANSITION_SPARES_BACKEND;
      const d = this.activity.decide({
        constant: 'health.HEALTH_NEVER_RETRY_TIMED_OUT_CALLS', action: 'skip', machine, studio: fullId,
        summary: `'${name}' on ${fullId} got no answer within ${limit.ms / 1000} s (${limit.rule}); not resent`,
        agentText: transition ? AGENT_TEXT_REFUSALS_TRANSITION_TIMED_OUT : AGENT_TEXT_REFUSALS_CALL_TIMED_OUT,
        detail: { tool: name, target: fullId, seconds: Math.round(limit.ms / 1000), minutes: Math.round(limit.ms / 1000 / 60), marked: this.hooks.markedText?.(fullId) ?? '', timeoutMs: limit.ms, timeoutRule: limit.rule, resent },
      });
      // get_studio_state answers with what the gateway knows about the Studio (the Decision above still records the skip).
      const instead = this.hooks.timeoutAnswer?.(fullId, name, limit.ms);
      return instead ? markFault(instead, instead.isError ? 'roblox' : 'none') : markFault(textResult(d.forAgent(), true), 'roblox');
    }
  }

  /** The studios feature's targetGone, never throwing. @param {string} fullId */
  async #targetGone(fullId) {
    try { return (await this.hooks.targetGone?.(fullId)) ?? null; } catch { return null; }
  }

  /** A Studio call's error, to the callFailed hook (machines.staleLinkRestart); never throws. @param {string} machine @param {string} studio @param {string} tool @param {string} error */
  #noteFailed(machine, studio, tool, error) {
    try { this.hooks.callFailed?.({ machine, studio, tool, error }); } catch { /* a hook's fault never changes the call's answer */ }
  }

  /**
   * After a timeout: ping the machine's MCP server, and restart it only if
   * the server itself no longer answers (and, for a machine paired by code,
   * its app still does): Backend.restartIfSilent. One slow Studio never restarts it.
   * @param {Backend} backend @param {string} fullId @param {string} tool
   */
  async #checkAfterTimeout(backend, fullId, tool) {
    if (this.checking.has(backend.id)) return;
    this.checking.add(backend.id);
    try {
      await backend.restartIfSilent(fullId, tool);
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
        // The studios feature forgets windows that closed (and tells the queue and Rojo leases).
        const hook = this.hooks.noteListed;
        if (hook) {
          this.#hook(() => hook(b.id, parsed.map((s) => {
            const id = String(s.id);
            const name = typeof s.name === 'string' && s.name.trim() && s.name.trim() !== id ? s.name.trim() : null;
            return { id, name };
          })));
        }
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
    return {
      machines: this.machineRows(),
      studios: per.flatMap((p) => p.studios ?? []),
      problems: per.flatMap((p) => (p.problem ? [p.problem] : [])),
    };
  }

  /** Every enabled machine as the Studio list names it, without asking any. @returns {MachineRow[]} */
  machineRows() {
    const hub = this.hub();
    return this.enabled().map((b) => ({ name: b.id, label: b.label, state: b.state, autoPick: this.playtestsHere(b.id), ...(b.id === hub ? { hub: /** @type {const} */ (true) } : {}) }));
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
    return { hub: this.hub(), mode: this.mode, machines: [...this.backends.values()].map((b) => b.summary()), updatePending: this.updateHold() };
  }
}
