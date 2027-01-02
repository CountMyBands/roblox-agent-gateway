// @ts-check
// Playtests: the wait_for_playtest queue, start_stop_play through the
// gateway (Play-off refusal, warm-up hold, READY polling, datamodel hints)
// and get_console_output's filters. Needs the studios feature
// (ctx.deps.studios); see README.md in features/studios for the wiring.
// v2: lib/playtest-queue.js; server.js playtestCandidates() 2391-2405,
// callUnified() play parts, toolConsoleCompact(), tools() 2576-2585.
import { NotConnected, errorText, isTimeout } from '../../machines/backend.js';
import { fill, textOf, textResult } from '../../core/text.js';
import { realClock } from '../studios/health.js';
import { createPlaytestQueue } from './queue.js';
import { createPlay } from './play.js';
import { CONSOLE_FILTER_PROPERTIES, createConsole } from './console.js';
import { placeRefusal, playRefusal, playSetting, windowRefusal } from './agentPlay.js';
import { createEmulatedDevice } from './device.js';
import { PLAYTESTS_AUTO_PICK_NOT_HERE_TEXT, PLAYTESTS_AUTO_PICK_SKIP_UNKNOWN_PLACE, PLAYTESTS_AUTO_PICK_SKIP_UNRESPONSIVE, PLAYTESTS_TRANSITION_TOOLS } from '../../constants/playtests.js';
import { DEVICES_UPDATES_WAIT_FOR_TESTS_TEXT } from '../../constants/devices.js';
import { TOOLS_CONSOLE_FILTERS, TOOLS_START_STOP_PLAY_DESCRIPTION_SUFFIX } from '../../constants/tools.js';
import { AGENT_TEXT_REFUSALS_CALL_FAILED, AGENT_TEXT_REFUSALS_CALL_TIMED_OUT, AGENT_TEXT_REFUSALS_TOOL_NOT_ON_MACHINE, AGENT_TEXT_REFUSALS_TRANSITION_TIMED_OUT } from '../../constants/agentText.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../core/router.js').Router} Router
 * @typedef {import('../../core/text.js').ToolResult} ToolResult
 * @typedef {import('../../machines/backend.js').Tool} Tool
 * @typedef {import('../studios/index.js').Studios} Studios
 * @typedef {import('../studios/health.js').Clock} Clock
 * @typedef {import('./play.js').Forward} Forward
 * @typedef {import('./play.js').PlayHooks} PlayHooks
 *
 * @typedef {object} Deps
 * @property {Studios} studios                 the studios feature's interface (required)
 * @property {Forward} [forward]               sends a call to its Studio the way the router forwards Studio tools; callCtx.forward wins
 * @property {Clock} [clock]
 * @property {(ms: number) => Promise<void>} [sleep]
 * @property {PlayHooks} [hooks]
 *
 * @typedef {import('./queue.js').TurnOwner} TurnOwner
 * @typedef {{forward?: Forward, session?: string, turnOwner?: TurnOwner}} CallCtx  turnOwner: run_playtest's run, else the agent's MCP session owns the turn
 */

/**
 * @param {{rules: Registry, activity: Activity, router: Router, machines?: *, dataDir?: string, now?: () => number, deps: Deps}} ctx
 */
export function createFeature(ctx) {
  const { rules, activity, router } = ctx;
  const deps = ctx.deps;
  if (!deps?.studios) throw new Error('the playtests feature needs ctx.deps.studios (the studios feature\'s interface)');
  const { studios } = deps;
  const clock = deps.clock ?? (ctx.now ? { ...realClock, now: ctx.now } : realClock);
  const sleep = deps.sleep ?? ((/** @type {number} */ ms) => new Promise((resolve) => clock.setTimer(resolve, ms)));
  /** @type {PlayHooks} */
  const hooks = { ...(deps.hooks ?? {}) };

  /** @param {string} fullId */
  const labelOf = (fullId) => studios.machine(fullId)?.label;

  /**
   * Why a Studio's machine cannot be reached now, or null while it is connected
   * (PLAYTESTS_MACHINE_DOWN_ENDS_TURN).
   * @param {string} fullId @returns {string|null}
   */
  function machineDown(fullId) {
    const backend = studios.machine(fullId);
    const machine = fullId.slice(0, fullId.indexOf(':'));
    if (!backend) return `its machine '${machine}' is no longer one of this gateway's machines`;
    if (backend.state === 'connected') return null;
    return `its machine '${machine}' (${backend.label}) is ${backend.state === 'down' ? 'down' : 'not connected'}`;
  }

  /**
   * Every open Studio, for wait_for_playtest to pick from when an agent names
   * none: its place, or why it may not be picked.
   */
  async function playtestCandidates() {
    const { studios: rows } = await studios.list();
    return rows.map((s) => {
      const place = s.place && !s.placeStale ? { placeId: s.place.placeId, universeId: s.place.universeId, name: s.place.name } : null;
      const updating = router.hooks?.hostUpdating?.(s.machine);
      const excluded = updating ? fill(DEVICES_UPDATES_WAIT_FOR_TESTS_TEXT, { machine: s.machine, version: updating.version })
        : !studios.autoPick(s.machine) ? fill(PLAYTESTS_AUTO_PICK_NOT_HERE_TEXT, { machine: s.machine })
        : PLAYTESTS_AUTO_PICK_SKIP_UNRESPONSIVE && s.state !== 'ok' ? 'connected but not answering'
        : !s.agentPlay ? `Play is turned off for agents here (${playSetting(rules, s.machine)})`
        : PLAYTESTS_AUTO_PICK_SKIP_UNKNOWN_PLACE && !place ? `its place is not known (${s.placeProblem || 'unpublished, or not read yet'})`
        : windowRefusal({ fullId: s.target_studio_id, owner: s.owner }) ? (s.owner === 'startPage' ? 'on its Start Page (no place open)' : "the user's own Studio")
        : placeRefusal({ rules, fullId: s.target_studio_id, placeId: place?.placeId }) ? "its place is on the Places agents can't playtest list"
        : null;
      return { target_studio_id: s.target_studio_id, name: s.name, place, ...(excluded ? { excluded } : {}) };
    });
  }

  const queue = createPlaytestQueue({
    rules, activity, clock,
    studio: {
      parse: (raw) => studios.parse(raw),
      studioState: (fullId) => studios.studioState(fullId),
      playRefusal: (fullId) => playRefusal({ rules, fullId, label: labelOf(fullId) }),
      windowRefusal: (fullId) => windowRefusal({ fullId, owner: studios.ownerOf?.(fullId) }) ?? placeRefusal({ rules, fullId, placeId: studios.placeEntry?.(fullId)?.info?.placeId }),
      playtestCandidates,
      studioClosed: (fullId) => studios.studioClosed(fullId),
      machineDown,
      // A multi-client test's server and players count with the Studio it was started from.
      callRunning: (fullId) => studios.sessionOf(fullId).some((id) => studios.busy(id) > 0),
    },
  });
  const unsubscribe = studios.onGone((fullId) => queue.studioGone(fullId));
  studios.setHooks({ playtestHolder: (fullId) => queue.holderOf(fullId) });
  const play = createPlay({ rules, activity, studios, queue, clock, sleep, hooks });
  const consoleTool = createConsole({ rules, activity, studios, router });
  const emulated = createEmulatedDevice({ activity, studios });

  /**
   * The fallback when the router gives no callCtx.forward: the call goes
   * straight to its Studio through the breaker, with the router's time limit,
   * and a timed-out call is never resent.
   * @type {Forward}
   */
  async function directForward(name, args) {
    const t = studios.parse(args.target_studio_id);
    if ('problem' in t) return textResult(`Tool '${name}' needs a target_studio_id. ${t.problem}`, true);
    const { backend, fullId, machine } = t;
    if (!backend.tools.some((x) => x.name === name)) return textResult(fill(AGENT_TEXT_REFUSALS_TOOL_NOT_ON_MACHINE, { tool: name, machine, label: backend.label }), true);
    const { target_studio_id: _t, ...rest } = args;
    const limit = router.timeoutFor(name, machine);
    try {
      return /** @type {ToolResult} */ (await studios.guardCall(t, name, limit.ms, () => backend.call(name, studios.withStudioId(backend, name, rest, t.studioId), limit.ms)));
    } catch (e) {
      if (e instanceof NotConnected || !isTimeout(e)) return textResult(fill(AGENT_TEXT_REFUSALS_CALL_FAILED, { target: fullId, machine, label: backend.label, tool: name, error: errorText(e) }), true);
      const instead = studios.timeoutAnswer(fullId, name, limit.ms);
      if (instead) return instead;
      const transition = PLAYTESTS_TRANSITION_TOOLS.includes(name);
      const d = activity.decide({
        constant: 'health.HEALTH_NEVER_RETRY_TIMED_OUT_CALLS', action: 'skip', machine, studio: fullId,
        summary: `'${name}' on ${fullId} got no answer within ${limit.ms / 1000} s (${limit.rule}); not resent`,
        agentText: transition ? AGENT_TEXT_REFUSALS_TRANSITION_TIMED_OUT : AGENT_TEXT_REFUSALS_CALL_TIMED_OUT,
        detail: { tool: name, target: fullId, seconds: Math.round(limit.ms / 1000), minutes: Math.round(limit.ms / 1000 / 60), marked: studios.markedText(fullId), timeoutMs: limit.ms, timeoutRule: limit.rule },
      });
      return textResult(d.forAgent(), true);
    }
  }
  /** @param {CallCtx|undefined} callCtx @returns {Forward} */
  const forwardOf = (callCtx) => callCtx?.forward ?? deps.forward ?? directForward;

  /**
   * A Studio tool the gateway extends: the Studio's own definition with the
   * gateway's additions, or a fallback when no machine offers it.
   * @param {string} name @param {(tool: Tool) => Tool} extend @param {*} fallbackSchema
   */
  const extending = (name, extend, fallbackSchema) => (/** @type {Tool|undefined} */ studioTool) => extend(studioTool ? structuredClone(studioTool) : { name, description: '', inputSchema: structuredClone(fallbackSchema) });

  const startStopPlay = {
    name: 'start_stop_play',
    extendsStudioTool: true,
    readOnly: false,
    describe: extending('start_stop_play', (tool) => ({ ...tool, description: `${tool.description || ''} ${TOOLS_START_STOP_PLAY_DESCRIPTION_SUFFIX}`.trim() }),
      { type: 'object', properties: { is_start: { type: 'boolean' } }, required: ['is_start'] }),
    get description() { return this.describe(undefined).description; },
    get inputSchema() { return this.describe(undefined).inputSchema; },
    /** @param {Record<string, *>} args @param {CallCtx} [callCtx] */
    handler: (args, callCtx) => play.startStopPlay(args ?? {}, forwardOf(callCtx)),
  };

  const getConsoleOutput = {
    name: 'get_console_output',
    extendsStudioTool: true,
    readOnly: true,
    describe: extending('get_console_output', (tool) => {
      if (!TOOLS_CONSOLE_FILTERS) return tool;
      const schema = tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object' };
      return { ...tool, inputSchema: { ...schema, properties: { ...(schema.properties || {}), ...structuredClone(CONSOLE_FILTER_PROPERTIES) } } };
    }, { type: 'object', properties: {} }),
    get description() { return this.describe(undefined).description; },
    get inputSchema() { return this.describe(undefined).inputSchema; },
    /** @param {Record<string, *>} args @param {CallCtx} [callCtx] */
    handler: (args, callCtx) => (TOOLS_CONSOLE_FILTERS ? consoleTool.getConsoleOutput(args ?? {}, forwardOf(callCtx)) : forwardOf(callCtx)('get_console_output', args ?? {})),
  };

  const waitForPlaytest = {
    ...queue.tool,
    readOnly: false,
    /** @param {Record<string, *>} args @param {CallCtx} [callCtx] */
    handler: (args, callCtx) => queue.toolWait(args ?? {}, { owner: callCtx?.turnOwner ?? (callCtx?.session ? { kind: 'session', id: callCtx.session } : null) }),
  };

  const setEmulatedDevice = {
    ...emulated.tool,
    /** @param {Record<string, *>} args @param {CallCtx} [callCtx] */
    handler: (args, callCtx) => emulated.setDevice(args ?? {}, forwardOf(callCtx)),
  };

  return {
    name: 'playtests',
    tools: [waitForPlaytest, startStopPlay, getConsoleOutput, setEmulatedDevice],
    playtests: {
      /** Adds the datamodel hint to any forwarded Studio call that failed mid transition. */
      decorateResult: play.decorateResult,
      /** Queues by Studio (dashboard, close_studio). */
      summary: () => queue.summary(),
      /** @param {string} fullId */
      holderOf: (fullId) => queue.holderOf(fullId),
      /** A run_playtest run or an agent's MCP session ended: the turns it took end (PLAYTESTS_RUN_END_ENDS_TURN, PLAYTESTS_SESSION_END_ENDS_TURN). @param {TurnOwner['kind']} kind @param {string} id */
      endTurnsOf: (kind, id) => queue.endTurnsOf(kind, id),
      /** A run_playtest run's turn on its own copy, at once when nobody else queues there (else null: wait_for_playtest). @param {string} fullId @param {string} label @param {TurnOwner} owner */
      grantOwn: (fullId, label, owner) => queue.grantOwn(fullId, label, owner),
      /** An agent's call named this Studio (testCopies.idleCloseMinutes ends a turn unused that long). @param {string} fullId */
      touch: (fullId) => queue.touch(fullId),
      /**
       * Stops Play in a window for the user's own Save or Publish (launch/userActions.js), as start_stop_play does: a
       * recording is ended first, and the turn held there ends with it. ok once the window is back in Edit mode.
       * @param {string} fullId @returns {Promise<{ok: boolean, error?: string}>}
       */
      async stopPlay(fullId) {
        const r = await startStopPlay.handler({ target_studio_id: fullId, is_start: false });
        const state = await studios.studioState(fullId).catch(() => null);
        return state?.mode === 'Edit' ? { ok: true } : { ok: false, error: r.isError ? textOf(r) : 'Studio is still in Play mode' };
      },
      /** Call after any rule change: tickets on Studios that lost agent Play end now. */
      rulesChanged: () => queue.refusePlayDisabled(),
      /** Before a restart: every long-poll answers now. */
      drain: () => queue.drain(),
      /** @param {string} fullId */
      playRefusal: (fullId) => playRefusal({ rules, fullId, label: labelOf(fullId) }),
      playtestCandidates,
      /** @param {PlayHooks} more */
      setHooks: (more) => { Object.assign(hooks, more); },
      queue,
      play,
    },
    start() { queue.start(); },
    stop() { queue.stop(); unsubscribe(); },
  };
}
