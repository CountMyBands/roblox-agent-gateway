// @ts-check
// start_stop_play through the gateway: refused at once where agents may not
// start Play; a start on a window that just connected is held until it is
// playtests.warmupSeconds old; the playtest queue sees every transition; once
// Studio takes it, the gateway polls get_studio_state so the agent gets one
// clean READY answer. Any Studio call that fails because Play is mid
// transition gets a hint saying whether to wait or which mode Studio settled in.
// v2: server.js playWarmup() 2423-2438, callUnified() start_stop_play parts
// 2443-2447, 2484-2537, waitForPlayTransition() 2222-2247, datamodelHint() 2254-2275.
import { fill, textOf, textResult } from '../../core/text.js';
import { parseStudioState } from '../studios/index.js';
import { placeRefusal, playRefusal, windowRefusal } from './agentPlay.js';
import {
  PLAYTESTS_ASYNC_START_ACCEPTED_TEXT, PLAYTESTS_ASYNC_START_PATTERN, PLAYTESTS_READY_EDIT_TEXT,
  PLAYTESTS_READY_LATEST_MAX_CHARS, PLAYTESTS_READY_MAX_MS, PLAYTESTS_READY_PATTERNS, PLAYTESTS_READY_PLAY_TEXT, PLAYTESTS_READY_POLL_MS, PLAYTESTS_READY_FIRST_POLL_MS, PLAYTESTS_SCRIPTED_WARMUP_MAX_SECONDS,
  PLAYTESTS_READY_REPORT_MAX_CHARS, PLAYTESTS_READY_STATE_TIMEOUT_MS, PLAYTESTS_SETTLED_DATAMODELS, PLAYTESTS_STILL_SETTLING_LATEST_TEXT,
  PLAYTESTS_STOP_PLAY_STOPS_RECORDING_FIRST, PLAYTESTS_TRANSIENT_ERROR_HINTS, PLAYTESTS_TRANSIENT_ERROR_PATTERN,
} from '../../constants/playtests.js';
import {
  AGENT_TEXT_HINTS_EDIT_MODE, AGENT_TEXT_HINTS_PLAY_RUNNING, AGENT_TEXT_HINTS_SETTLED_RETRY, AGENT_TEXT_HINTS_STILL_SETTLING,
  AGENT_TEXT_HINTS_TRANSIENT, AGENT_TEXT_NOTES_CLOSE_YOUR_COPY,
} from '../../constants/agentText.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../core/text.js').ToolResult} ToolResult
 * @typedef {import('../studios/index.js').Studios} Studios
 * @typedef {import('../studios/health.js').Clock} Clock
 * @typedef {import('./queue.js').PlaytestQueue} PlaytestQueue
 * @typedef {(name: string, args: Record<string, *>) => Promise<ToolResult>} Forward
 *
 * @typedef {object} PlayHooks
 * @property {(fullId: string) => *} [testCopyOf]  the test copy record when the Studio is one
 * @property {(fullId: string) => Promise<void>} [beforePlayStop]  stops a running video_capture first (capture feature)
 * @property {(fullId: string) => Promise<void>} [beforePlayStart]  waits for recordings in other Studios on the machine (RECORDINGS_HOLD_PLAY_STARTS)
 * @property {(fullId: string) => void} [afterPlayStart]  Play has started (or failed to): recordings there may start again
 */

const STATE_TOOL = 'get_studio_state';
const TRANSIENT = new RegExp(PLAYTESTS_TRANSIENT_ERROR_PATTERN, 'i');
const ASYNC_START = new RegExp(PLAYTESTS_ASYNC_START_PATTERN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
const [PLAY_READY, EDIT_READY] = PLAYTESTS_READY_PATTERNS.map((p) => new RegExp(p, 'i'));
const append = (/** @type {ToolResult} */ result, /** @type {string} */ text) => { result.content = [...(result.content || []), { type: 'text', text }]; };

/**
 * @param {{rules: Registry, activity: Activity, studios: Studios, queue: PlaytestQueue, clock: Clock, sleep: (ms: number) => Promise<void>, hooks: PlayHooks}} o
 */
export function createPlay({ rules, activity, studios, queue, clock, sleep, hooks }) {
  /** @param {string} fullId */
  const machineOf = (fullId) => fullId.slice(0, fullId.indexOf(':'));

  /**
   * Holds a start on a window younger than playtests.warmupSeconds until it
   * is that old (a run_playtest run's own copy: at most
   * PLAYTESTS_SCRIPTED_WARMUP_MAX_SECONDS, as a crash there is retried).
   * Its age comes from the launch record, else from when the
   * gateway first listed it; a window already open when the gateway started
   * is old. Returns the hold's Decision, or null.
   * @param {string} fullId
   */
  async function warmup(fullId) {
    const machine = machineOf(fullId);
    const setting = Number(rules.get('playtests.warmupSeconds', { machine }));
    const seconds = queue.heldByRun(fullId) ? Math.min(setting, PLAYTESTS_SCRIPTED_WARMUP_MAX_SECONDS) : setting;
    if (!(seconds > 0)) return null;
    const opened = studios.windowOpenedAt(fullId);
    const since = opened.from === 'launch' || opened.from === 'listed' ? opened.at : null;
    const waitMs = since ? since + seconds * 1000 - clock.now() : 0;
    if (waitMs <= 0) return null;
    const d = activity.decide({
      rule: 'playtests.warmupSeconds', action: 'hold', machine, studio: fullId,
      summary: `Held Play on ${fullId} for ${Math.round(waitMs / 1000)} s: the window connected ${Math.round((clock.now() - /** @type {number} */ (since)) / 1000)} s ago`,
      detail: { seconds: Math.round(waitMs / 1000), waitMs, openedFrom: opened.from },
    });
    await sleep(waitMs);
    return d;
  }

  /**
   * After Studio takes a start or stop, poll get_studio_state until the new
   * mode is usable. The Studio is marked busy meanwhile, so the gateway's own
   * probes leave it alone, and a slow answer is not held against it.
   * @param {string} fullId @param {boolean} isStart @returns {Promise<string|null>}
   */
  async function waitForTransition(fullId, isStart) {
    const backend = studios.machine(fullId);
    if (!backend?.tools.some((tool) => tool.name === STATE_TOOL)) return null;
    const deadline = clock.now() + PLAYTESTS_READY_MAX_MS;
    let lastText = '';
    // The first look comes soon (most transitions settle in a second or two), then each wait doubles up to the poll interval.
    let waitMs = PLAYTESTS_READY_FIRST_POLL_MS;
    return studios.busyWhile(fullId, async () => {
      while (clock.now() < deadline) {
        await sleep(waitMs);
        waitMs = Math.min(PLAYTESTS_READY_POLL_MS, waitMs * 2);
        try {
          const state = await studios.rawCall(fullId, STATE_TOOL, {}, PLAYTESTS_READY_STATE_TIMEOUT_MS);
          studios.healthMonitor.succeeded(fullId);
          lastText = textOf(state);
          if (!state.isError && lastText) {
            const hasPlay = PLAY_READY.test(lastText);
            const hasEdit = EDIT_READY.test(lastText);
            if (isStart && hasPlay) return fill(PLAYTESTS_READY_PLAY_TEXT, { state: lastText.slice(0, PLAYTESTS_READY_REPORT_MAX_CHARS) });
            if (!isStart && hasEdit && !hasPlay) return fill(PLAYTESTS_READY_EDIT_TEXT, { state: lastText.slice(0, PLAYTESTS_READY_REPORT_MAX_CHARS) });
          }
        } catch { /* still coming up */ }
      }
      const d = activity.decide({
        constant: 'playtests.PLAYTESTS_READY_MAX_MS', action: 'skip', machine: machineOf(fullId), studio: fullId,
        summary: `Stopped waiting for ${isStart ? 'Play' : 'Edit'} on ${fullId} after ${Math.round(PLAYTESTS_READY_MAX_MS / 1000)} s`,
        agentText: fill(AGENT_TEXT_HINTS_STILL_SETTLING, { latest: lastText ? fill(PLAYTESTS_STILL_SETTLING_LATEST_TEXT, { state: lastText.slice(0, PLAYTESTS_READY_LATEST_MAX_CHARS) }) : '' }),
      });
      return d.agentText;
    });
  }

  /**
   * A missing datamodel is either a transition in progress, where waiting is
   * right, or a Studio settled in the other mode, where waiting never ends.
   * Ask the Studio which before advising.
   * @param {string} fullId @param {string|undefined} requested @param {string} errorMessage
   */
  async function datamodelHint(fullId, requested, errorMessage) {
    if (ASYNC_START.test(errorMessage)) return AGENT_TEXT_HINTS_TRANSIENT;
    /** @type {{mode: string, available: string[]}|null} */
    let state = null;
    if (studios.machine(fullId)?.tools.some((tool) => tool.name === STATE_TOOL)) {
      try {
        const reply = await studios.rawCall(fullId, STATE_TOOL, {}, PLAYTESTS_READY_STATE_TIMEOUT_MS);
        if (!reply.isError) state = parseStudioState(textOf(reply));
      } catch { /* treat as a transition */ }
    }
    const settledSet = state ? /** @type {Record<string, readonly string[]>} */ (PLAYTESTS_SETTLED_DATAMODELS)[state.mode] : undefined;
    if (!state || !settledSet || !settledSet.every((dm) => state.available.includes(dm))) return AGENT_TEXT_HINTS_TRANSIENT;
    const available = state.available.join(', ');
    if (requested && state.available.includes(requested)) return fill(AGENT_TEXT_HINTS_SETTLED_RETRY, { mode: state.mode, datamodel: requested, available });
    const missing = requested ? `, so there is no ${requested} datamodel` : '';
    return fill(state.mode === 'Play' ? AGENT_TEXT_HINTS_PLAY_RUNNING : AGENT_TEXT_HINTS_EDIT_MODE, { available, missing });
  }

  /**
   * Adds the datamodel hint to a Studio call that failed because Play is mid
   * transition (or settled in the other mode). Call it on every forwarded
   * Studio call's result.
   * @param {{fullId: string, args?: Record<string, *>, result: ToolResult}} o @returns {Promise<ToolResult>}
   */
  async function decorateResult({ fullId, args = {}, result }) {
    if (!PLAYTESTS_TRANSIENT_ERROR_HINTS || !result?.isError) return result;
    const text = textOf(result);
    if (!TRANSIENT.test(text)) return result;
    append(result, await datamodelHint(fullId, args.datamodel_type, text));
    return result;
  }

  /**
   * start_stop_play. forward sends the call to the Studio the way the router
   * forwards any Studio tool (breaker, time limit, never resent).
   * @param {Record<string, *>} args @param {Forward} forward @returns {Promise<ToolResult>}
   */
  async function startStopPlay(args, forward) {
    const t = studios.parse(args.target_studio_id);
    if ('problem' in t) return textResult(`Tool 'start_stop_play' needs a target_studio_id. ${t.problem}`, true);
    const { fullId } = t;
    const isStart = args.is_start !== false;
    if (isStart) {
      const refused = playRefusal({ rules, fullId, label: t.backend.label });
      if (refused) {
        const value = { ...refused.refusal, error: activity.decide(refused.decision).forAgent() };
        return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError: true };
      }
      // PLAYTESTS_ONLY_GATEWAY_WINDOWS: never Play in a window on its Start Page or in the user's own Studio, nor in a
      // place on the user's list (playtests.placesAgentsCantPlaytest).
      const notOurs = windowRefusal({ fullId, owner: studios.ownerOf?.(fullId) }) ?? placeRefusal({ rules, fullId, placeId: studios.placeEntry?.(fullId)?.info?.placeId });
      if (notOurs) {
        const value = { ...notOurs.refusal, error: activity.decide(notOurs.decision).forAgent() };
        return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError: true };
      }
      // The queue orders agents that cooperate; Play is never refused for
      // skipping it (PLAYTESTS_QUEUE_ENFORCED).
    }
    // From here the turn is in use: the gateway's own holds below must not run it out (PLAYTESTS_QUEUE_GRANT_TTL_MS).
    queue.beforePlay(fullId, isStart);
    let accepted = false;
    try {
      const held = isStart ? await warmup(fullId) : null;
      // RECORDINGS_HOLD_PLAY_STARTS: Play starting here empties the machine's capture folder (other Studios' recordings).
      if (isStart && hooks.beforePlayStart) await hooks.beforePlayStart(fullId);
      // A video_capture running when Play stops would be lost: stop it first.
      if (!isStart && PLAYTESTS_STOP_PLAY_STOPS_RECORDING_FIRST && hooks.beforePlayStop) await hooks.beforePlayStop(fullId).catch(() => {});
      // playtests.transitionWaitSeconds: from the send to READY, agent calls to this Studio wait (studios.transitionBarrier).
      /** @type {<T>(fn: () => Promise<T>) => Promise<T>} */
      const during = (fn) => (studios.transitionWhile ? studios.transitionWhile(fullId, fn) : fn());
      const sent = await during(async () => {
        const answer = await forward('start_stop_play', args);
        // Studio answers an accepted start with "Start play hasn't finished yet": initiation, not failure.
        const started = Boolean(answer.isError) && ASYNC_START.test(textOf(answer));
        accepted = !answer.isError || started;
        return { answer, started, readiness: accepted ? await waitForTransition(fullId, isStart) : null };
      });
      let result = sent.answer;
      const asyncStart = sent.started;
      if (accepted) {
        const readiness = sent.readiness;
        if (readiness && asyncStart && /READY/.test(readiness)) result = textResult(fill(PLAYTESTS_ASYNC_START_ACCEPTED_TEXT, { readiness }));
        else if (readiness) append(result, readiness);
        if (held) append(result, held.forAgent());
        if (!isStart && hooks.testCopyOf?.(fullId)) append(result, fill(AGENT_TEXT_NOTES_CLOSE_YOUR_COPY, { target: fullId }));
      }
      return await decorateResult({ fullId, args, result });
    } finally {
      if (isStart) hooks.afterPlayStart?.(fullId);
      queue.afterPlay(fullId, isStart, accepted);
    }
  }

  /**
   * A Play that starts some other way than start_stop_play (run_playtest's multi-client test, started from the copy's
   * Edit by StudioTestService) gets what start_stop_play gives one: the refusal where agents may not play, the
   * warm-up hold, and the recordings hold (Play starting on a machine empties its capture folder).
   * @template T @param {string} fullId @param {() => Promise<T>} start
   * @returns {Promise<{ok: true, value: T}|{ok: false, error: string}>}
   */
  async function guardedStart(fullId, start) {
    const t = studios.parse(fullId);
    if ('problem' in t) return { ok: false, error: t.problem };
    const refused = playRefusal({ rules, fullId, label: t.backend.label });
    if (refused) return { ok: false, error: activity.decide(refused.decision).forAgent() };
    await warmup(fullId);
    if (hooks.beforePlayStart) await hooks.beforePlayStart(fullId);
    try { return { ok: true, value: await start() }; } finally { hooks.afterPlayStart?.(fullId); }
  }

  return { warmup, waitForTransition, datamodelHint, decorateResult, startStopPlay, guardedStart };
}
