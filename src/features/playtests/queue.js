// @ts-check
// Agents sharing one Studio take turns at playtesting: a Studio runs one
// playtest at a time, and an agent that stops someone else's session (or
// starts one over it) wrecks that agent's test. wait_for_playtest puts a
// ticket in the Studio's FIFO queue and long-polls until the ticket is at the
// front AND the Studio is settled in Edit mode; it is then that agent's turn,
// and the turn lasts until the Studio is back in Edit mode.
//
// The queue only coordinates agents that use it (PLAYTESTS_QUEUE_ENFORCED is
// false): it watches the Studio instead - Play coming up is the turn
// in use, Edit coming back is its end, however either happened. Nothing here
// trusts an agent to come back: a waiting ticket that stops polling is
// dropped (PLAYTESTS_QUEUE_WAITING_TTL_MS), and a turn that is never started
// expires (PLAYTESTS_QUEUE_GRANT_TTL_MS).
//
// A turn in Play also ends when nothing could ever end it through Edit: its
// machine is down (PLAYTESTS_MACHINE_DOWN_ENDS_TURN), the run_playtest run or
// the agent's MCP session that took it has ended (PLAYTESTS_RUN_END_ENDS_TURN,
// PLAYTESTS_SESSION_END_ENDS_TURN), or no agent has called into its Studio for
// testCopies.idleCloseMinutes (0: never). Every held turn holds an update's
// drain, so each such end is a Decision saying why. Play is left running; the
// next turn starts only once the Studio is back in Edit.
//
// A Studio whose Play is off for agents (start_stop_play turned off, tools.disabled) has no queue:
// wait_for_playtest refuses at once, and tickets already queued there are
// ended and told on their next poll.
//
// Without a target_studio_id the gateway picks the eligible Studio with the
// shortest wait and says which; such a ticket keeps its place across polls,
// and is moved if its Studio closes or loses Play for agents.
// v2: lib/playtest-queue.js (whole file).
import crypto from 'node:crypto';
import { fill } from '../../core/text.js';
import { realClock } from '../studios/health.js';
import {
  PLAYTESTS_AUTO_PICK_MAX_MOVES_PER_CALL, PLAYTESTS_AUTO_PICK_REFUSE_AMBIGUOUS_PLACE, PLAYTESTS_QUEUE_AMBIGUOUS_TEXT, PLAYTESTS_QUEUE_DESCRIPTION_TEXT,
  PLAYTESTS_QUEUE_ENDED_MEMORY, PLAYTESTS_QUEUE_GRANTED_NEXT_TEXT, PLAYTESTS_QUEUE_GRANT_TTL_MS, PLAYTESTS_QUEUE_LABEL_MAX_CHARS,
  PLAYTESTS_QUEUE_MAX_WAIT_MS, PLAYTESTS_QUEUE_NO_STUDIO_TEXT, PLAYTESTS_QUEUE_OUTSIDE_NOTE_TEXT, PLAYTESTS_QUEUE_PICKED_USE_TEXT,
  PLAYTESTS_QUEUE_PLAYING_NEXT_TEXT, PLAYTESTS_QUEUE_POLL_MS, PLAYTESTS_QUEUE_STOP_TEXT, PLAYTESTS_QUEUE_TOO_MANY_MOVES_TEXT,
  PLAYTESTS_QUEUE_UNREADABLE_NOTE_TEXT, PLAYTESTS_QUEUE_WAITING_NEXT_TEXT, PLAYTESTS_QUEUE_WAITING_PICKED_NEXT_TEXT, PLAYTESTS_QUEUE_WAITING_TTL_MS,
  PLAYTESTS_QUEUE_WAIT_MS, PLAYTESTS_QUEUE_WAIT_SECONDS_DESCRIPTION_TEXT, PLAYTESTS_SETTLED_DATAMODELS, PLAYTESTS_STUDIO_GONE_ENDS_TURN,
  PLAYTESTS_TOOLS_CHANGE_REFUSES_QUEUED, PLAYTESTS_MACHINE_DOWN_ENDS_TURN, PLAYTESTS_RUN_END_ENDS_TURN, PLAYTESTS_SESSION_END_ENDS_TURN,
} from '../../constants/playtests.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../rules/decision.js').DecisionInit} DecisionInit
 * @typedef {import('../studios/health.js').Clock} Clock
 * @typedef {import('./agentPlay.js').PlayRefusal} PlayRefusal
 * @typedef {{mode: string, available: string[]}} StudioState
 * @typedef {{placeId: number, universeId: number, name: string}} CandidatePlace
 * @typedef {{target_studio_id: string, name: string, place: CandidatePlace|null, excluded?: string|null}} Candidate
 *
 * @typedef {object} QueueStudio  what the queue needs from the gateway
 * @property {(raw: *) => ({fullId: string}|{problem: string})} parse
 * @property {(fullId: string) => Promise<StudioState|null>} studioState
 * @property {(fullId: string) => ({refusal: PlayRefusal, decision: DecisionInit}|null)} playRefusal
 * @property {(fullId: string) => ({refusal: *, decision: DecisionInit}|null)} [windowRefusal]  PLAYTESTS_ONLY_GATEWAY_WINDOWS: a Start Page or user's own window
 * @property {() => Promise<Candidate[]>} playtestCandidates
 * @property {(fullId: string) => Promise<boolean>} studioClosed
 * @property {(fullId: string) => string|null} [machineDown]  why the Studio's machine cannot be reached now ("'X' is down"), or null while it is connected
 * @property {(fullId: string) => boolean} [callRunning]  a call is running in the Studio now, or in its multi-client test's server or players
 *
 * @typedef {{kind: 'run'|'session', id: string}} TurnOwner  who took a ticket: a run_playtest run or an agent's MCP session
 *
 * @typedef {object} Pick
 * @property {number|null} placeId
 * @property {number|null} universeId
 * @property {string} [name]
 * @property {CandidatePlace} [place]
 * @property {string} [why]
 *
 * @typedef {object} Ticket
 * @property {string} id
 * @property {string} studio
 * @property {string} label
 * @property {'waiting'|'granted'|'playing'} state
 * @property {number} createdAt
 * @property {number} seenAt
 * @property {number|null} grantedAt
 * @property {number|null} playingAt
 * @property {number} polling
 * @property {boolean} starting
 * @property {Pick} [pick]
 * @property {TurnOwner|null} owner
 * @property {number} usedAt  its agent's last call naming its Studio (touch), or its last poll
 *
 * @typedef {{holder: Ticket|null, waiting: Ticket[], lastState: StudioState|null, pumping: Promise<void>|null}} Queue
 * @typedef {{reason: string, refusal: PlayRefusal|null, closed: boolean, studio: string, label: string, pick: Pick|null}} Ended
 */

const seconds = (/** @type {number} */ ms) => Math.max(0, Math.round(ms / 1000));
const TICKET_BYTES = 6; // not-a-rule: ticket id length in random bytes
const MINUTE_MS = 60 * 1000; // not-a-rule: unit conversion
/** @param {StudioState|null|undefined} state */
export const isEditSettled = (state) => state?.mode === 'Edit' && PLAYTESTS_SETTLED_DATAMODELS.Edit.every((dm) => state.available.includes(dm));
/** @param {StudioState|null|undefined} state */
export const isPlaySettled = (state) => state?.mode === 'Play' && PLAYTESTS_SETTLED_DATAMODELS.Play.every((dm) => state.available.includes(dm));

/**
 * @param {{rules: Registry, activity: Activity, studio: QueueStudio, clock?: Clock}} o
 */
export function createPlaytestQueue({ rules, activity, studio, clock = realClock }) {
  /** @type {Map<string, Queue>} */
  const queues = new Map();
  /** @type {Map<string, Ticket>} */
  const tickets = new Map();
  /** @type {Map<string, Ended>} so a late caller is told why its ticket ended */
  const ended = new Map();
  /** @type {Set<() => void>} */
  let wakers = new Set();
  let draining = false;
  /** @type {*} */
  let timer = null;

  const machineOf = (/** @type {string} */ fullId) => fullId.slice(0, fullId.indexOf(':'));
  /** @param {string} fullId */
  const playRefusal = (fullId) => studio.playRefusal(fullId);
  /** @param {DecisionInit} init */
  const decide = (init) => activity.decide(init);

  /** @param {string} fullId @returns {Queue} */
  const queueFor = (fullId) => {
    let queue = queues.get(fullId);
    if (!queue) { queue = { holder: null, waiting: [], lastState: null, pumping: null }; queues.set(fullId, queue); }
    return queue;
  };

  function wakeAll() {
    const current = wakers;
    wakers = new Set();
    for (const wake of current) wake();
  }
  /** @param {number} ms */
  const nap = (ms) => new Promise((resolve) => {
    const handle = clock.setTimer(done, ms);
    function done() { clock.clearTimer(handle); wakers.delete(done); resolve(undefined); }
    wakers.add(done);
  });

  /** @param {Ticket} ticket */
  const named = (ticket) => `ticket ${ticket.id}${ticket.label ? ` (${ticket.label})` : ''}`;

  /**
   * @param {Ticket} ticket @param {string} reason
   * @param {{refusal?: PlayRefusal|null, closed?: boolean, decision?: Omit<DecisionInit, 'summary'|'action'|'machine'|'studio'> & {action?: DecisionInit['action']}}} [o]
   *   decision: the rule or constant behind an automatic end (expiry, drop, Studio gone, Play off)
   */
  function end(ticket, reason, { refusal = null, closed = false, decision } = {}) {
    const queue = queues.get(ticket.studio);
    if (queue) {
      if (queue.holder === ticket) queue.holder = null;
      queue.waiting = queue.waiting.filter((entry) => entry !== ticket);
    }
    tickets.delete(ticket.id);
    ended.set(ticket.id, { reason, refusal, closed, studio: ticket.studio, label: ticket.label, pick: ticket.pick || null });
    if (ended.size > PLAYTESTS_QUEUE_ENDED_MEMORY) ended.delete(/** @type {string} */ (ended.keys().next().value));
    const summary = `Playtest ${named(ticket)} on ${ticket.studio} ended: ${reason}`;
    if (decision) decide({ action: 'close', ...decision, machine: machineOf(ticket.studio), studio: ticket.studio, summary, agentText: summary, detail: { ...(decision.detail ?? {}), ticket: ticket.id, label: ticket.label || null, reason, ...(ticket.owner ? { takenBy: ticket.owner.kind === 'run' ? ticket.owner.id : 'an agent session' } : {}) } });
    else activity.event({ type: 'playtest', machine: machineOf(ticket.studio), studio: ticket.studio, message: `${named(ticket)} ended: ${reason}` });
    wakeAll();
  }

  /** @param {Queue} queue @param {Ticket} ticket */
  function grant(queue, ticket) {
    queue.holder = ticket;
    ticket.state = 'granted';
    ticket.grantedAt = clock.now();
    ticket.usedAt = ticket.grantedAt;
    activity.event({ type: 'playtest', machine: machineOf(ticket.studio), studio: ticket.studio, message: `granted to ${named(ticket)}; ${queue.waiting.length} still waiting` });
    wakeAll();
  }

  /**
   * Play off for agents on a Studio: every ticket that could only ever wait
   * or hold an unusable turn there ends, and says why. A playtest already
   * running is left alone. True if Play is off.
   * @param {string} fullId
   */
  function refuseIfPlayDisabled(fullId) {
    const refused = playRefusal(fullId);
    if (!refused) return false;
    const queue = queues.get(fullId);
    if (queue && PLAYTESTS_TOOLS_CHANGE_REFUSES_QUEUED) {
      const doomed = [...queue.waiting, ...(queue.holder?.state === 'granted' ? [queue.holder] : [])];
      for (const ticket of doomed) end(ticket, 'Play was turned off for agents on this Studio', { refusal: refused.refusal, decision: { rule: 'tools.disabled' } });
      if (!queue.holder && !queue.waiting.length) queues.delete(fullId);
    }
    return true;
  }

  /** Every queue, now (after a settings change), so long-polls answer at once. */
  function refusePlayDisabled() {
    for (const fullId of [...queues.keys()]) refuseIfPlayDisabled(fullId);
  }

  /**
   * A Studio whose state could not be read may have closed. Its holder's turn
   * ends with it, and tickets the gateway picked it for end too, so their
   * agents are picked another; waiting tickets on a Studio the agent named
   * are left (unpolled, they drop by themselves). True if it is closed.
   * @param {string} fullId @param {Queue} queue
   */
  async function endIfClosed(fullId, queue) {
    const doomed = [...queue.waiting.filter((ticket) => ticket.pick), ...(queue.holder ? [queue.holder] : [])];
    if (!doomed.length || !PLAYTESTS_STUDIO_GONE_ENDS_TURN) return false;
    if (!await studio.studioClosed(fullId).catch(() => false)) return false;
    for (const ticket of doomed) if (tickets.has(ticket.id)) end(ticket, `'${fullId}' is no longer open`, { closed: true, decision: { constant: 'playtests.PLAYTESTS_STUDIO_GONE_ENDS_TURN' } });
    return true;
  }

  /**
   * The gateway saw the Studio leave its machine's list: the holder's turn
   * ends now, and waiting tickets the gateway picked end too.
   * @param {string} fullId @param {string} [why]
   */
  function studioGone(fullId, why = 'is no longer open') {
    const queue = queues.get(fullId);
    if (!queue || !PLAYTESTS_STUDIO_GONE_ENDS_TURN) return;
    for (const ticket of [...(queue.holder ? [queue.holder] : []), ...queue.waiting.filter((x) => x.pick)]) {
      if (tickets.has(ticket.id)) end(ticket, `'${fullId}' ${why}`, { closed: true, decision: { constant: 'playtests.PLAYTESTS_STUDIO_GONE_ENDS_TURN' } });
    }
    if (!queue.holder && !queue.waiting.length) queues.delete(fullId);
  }

  /**
   * Hand the Studio to the next ticket once it is free: one state read at a
   * time per Studio, however many agents wait on it.
   * @param {string} fullId @returns {Promise<void>}
   */
  function pump(fullId) {
    if (refuseIfPlayDisabled(fullId)) return Promise.resolve();
    const queue = queues.get(fullId);
    if (!queue || queue.holder || !queue.waiting.length) return Promise.resolve();
    if (queue.pumping) return queue.pumping;
    const q = queue;
    q.pumping = (async () => {
      const state = await studio.studioState(fullId).catch(() => null);
      q.lastState = state;
      if (refuseIfPlayDisabled(fullId)) return;
      if (!state && await endIfClosed(fullId, q)) return;
      if (!q.holder && q.waiting.length && isEditSettled(state)) grant(q, /** @type {Ticket} */ (q.waiting.shift()));
    })().finally(() => { q.pumping = null; });
    return q.pumping;
  }

  /** @param {Ticket} ticket */
  function startPlaying(ticket) {
    ticket.state = 'playing';
    ticket.playingAt = clock.now();
    ticket.usedAt = ticket.playingAt;
  }

  // The watcher: expiries, turns that started or ended out of our sight, and
  // grants for queues whose agents are between polls.
  let sweeping = false;
  async function sweep() {
    if (sweeping) return;
    sweeping = true;
    try {
      const now = clock.now();
      for (const ticket of [...tickets.values()]) {
        if (ticket.state === 'waiting' && ticket.polling === 0 && now - ticket.seenAt > PLAYTESTS_QUEUE_WAITING_TTL_MS) {
          end(ticket, `dropped from the queue: not polled for ${seconds(PLAYTESTS_QUEUE_WAITING_TTL_MS)}s`, { decision: { constant: 'playtests.PLAYTESTS_QUEUE_WAITING_TTL_MS', action: 'skip' } });
        }
      }
      for (const [fullId, queue] of [...queues]) {
        refuseIfPlayDisabled(fullId);
        const holder = queue.holder;
        if (holder && !holder.starting) {
          // No Play there can be stopped or read: the turn could never see Edit come back.
          const down = PLAYTESTS_MACHINE_DOWN_ENDS_TURN ? studio.machineDown?.(fullId) ?? null : null;
          if (down) {
            end(holder, `${down}, so nothing can stop or read Play there`, { decision: { constant: 'playtests.PLAYTESTS_MACHINE_DOWN_ENDS_TURN' } });
            continue;
          }
          const state = await studio.studioState(fullId).catch(() => null);
          queue.lastState = state;
          if (!state) await endIfClosed(fullId, queue);
          if (queue.holder !== holder || holder.starting) continue;
          // The one idle time for copies and turns, its machine's value (the user 2026-12-10).
          const idleMs = Number(rules.get('testCopies.idleCloseMinutes', { machine: fullId.slice(0, fullId.indexOf(':')) })) * MINUTE_MS;
          const unused = clock.now() - holder.usedAt;
          if (holder.state === 'granted' && isPlaySettled(state)) {
            // Play came up without a start_stop_play we saw finish; the turn is in use either way.
            startPlaying(holder);
          } else if (holder.state === 'granted' && clock.now() - /** @type {number} */ (holder.grantedAt) > PLAYTESTS_QUEUE_GRANT_TTL_MS) {
            end(holder, `turn expired: play was not started within ${seconds(PLAYTESTS_QUEUE_GRANT_TTL_MS)}s`, { decision: { constant: 'playtests.PLAYTESTS_QUEUE_GRANT_TTL_MS', action: 'skip' } });
          } else if (holder.state === 'playing' && isEditSettled(state)) {
            end(holder, 'the playtest ended (Studio is back in Edit mode)');
          } else if (holder.state === 'playing' && holder.owner?.kind !== 'run' && idleMs > 0 && unused >= idleMs && !studio.callRunning?.(fullId)) {
            // run_playtest's turns end with their run (PLAYTESTS_RUN_END_ENDS_TURN): its own calls never touch.
            end(holder, `no agent called into its Studio for ${Math.round(unused / MINUTE_MS)} min (Play is still running there)`, { decision: { rule: 'testCopies.idleCloseMinutes', detail: { minutes: Math.round(unused / MINUTE_MS) } } });
          }
        }
        if (!queue.holder && queue.waiting.length) await pump(fullId);
        if (!queue.holder && !queue.waiting.length) queues.delete(fullId);
      }
    } finally {
      sweeping = false;
    }
  }

  /**
   * The run or MCP session that took these turns has ended: none of its turns can be stopped or released by it now.
   * @param {TurnOwner['kind']} kind @param {string} id
   * @returns {number} how many tickets ended
   */
  function endTurnsOf(kind, id) {
    const enabled = kind === 'run' ? PLAYTESTS_RUN_END_ENDS_TURN : PLAYTESTS_SESSION_END_ENDS_TURN;
    if (!enabled || !id) return 0;
    const mine = [...tickets.values()].filter((ticket) => ticket.owner?.kind === kind && ticket.owner.id === id);
    for (const ticket of mine) {
      const reason = kind === 'run'
        ? `its run_playtest run ${id} ended while still holding it${ticket.state === 'playing' ? ' (Play was not stopped there)' : ''}`
        : `its agent's MCP session ended${ticket.state === 'playing' ? ' (Play is still running there)' : ''}`;
      end(ticket, reason, { decision: { constant: kind === 'run' ? 'playtests.PLAYTESTS_RUN_END_ENDS_TURN' : 'playtests.PLAYTESTS_SESSION_END_ENDS_TURN', ...(ticket.state === 'waiting' ? { action: 'skip' } : {}) } });
      pump(ticket.studio).catch(() => {});
    }
    return mine.length;
  }

  /** An agent's call named a Studio: the turn held there is in use (testCopies.idleCloseMinutes). @param {string} fullId */
  function touch(fullId) {
    const holder = queues.get(fullId)?.holder;
    if (holder) holder.usedAt = clock.now();
  }

  /** @param {string} fullId @param {string} label @param {TurnOwner|null} [owner] */
  function enqueue(fullId, label, owner = null) {
    const now = clock.now();
    /** @type {Ticket} */
    const ticket = { id: `pt_${crypto.randomBytes(TICKET_BYTES).toString('hex')}`, studio: fullId, label, state: 'waiting', createdAt: now, seenAt: now, grantedAt: null, playingAt: null, polling: 0, starting: false, owner, usedAt: now };
    tickets.set(ticket.id, ticket);
    queueFor(fullId).waiting.push(ticket);
    activity.event({ type: 'playtest', machine: machineOf(fullId), studio: fullId, message: `${named(ticket)} queued at position ${queueFor(fullId).waiting.length}` });
    return ticket;
  }

  /** @param {Ticket} ticket */
  const who = (ticket) => ({ label: ticket.label || null, state: ticket.state, since: new Date(/** @type {number} */ (ticket.state === 'playing' ? ticket.playingAt : ticket.state === 'granted' ? ticket.grantedAt : ticket.createdAt)).toISOString() });

  /** @param {Ticket} ticket @param {string[]} notes */
  function describe(ticket, notes) {
    const queue = queueFor(ticket.studio);
    const pick = ticket.pick;
    const target = ticket.studio;
    const base = {
      ok: true, status: ticket.state, ticket: ticket.id, target_studio_id: target,
      ...(pick ? { picked_by: 'gateway', picked: { name: pick.name, place: pick.place, why: pick.why, ...(pick.placeId ? { place_id: pick.placeId } : {}), ...(pick.universeId ? { universe_id: pick.universeId } : {}) } } : {}),
      ...(notes.length ? { notes } : {}),
    };
    const use = pick ? fill(PLAYTESTS_QUEUE_PICKED_USE_TEXT, { target }) : '';
    const stop = fill(PLAYTESTS_QUEUE_STOP_TEXT, { target });
    if (ticket.state === 'granted') {
      return {
        ...base,
        waiting_behind: queue.waiting.length,
        start_within_seconds: seconds(PLAYTESTS_QUEUE_GRANT_TTL_MS - (clock.now() - /** @type {number} */ (ticket.grantedAt))),
        next: fill(PLAYTESTS_QUEUE_GRANTED_NEXT_TEXT, { use, target, stop }),
      };
    }
    if (ticket.state === 'playing') return { ...base, waiting_behind: queue.waiting.length, next: fill(PLAYTESTS_QUEUE_PLAYING_NEXT_TEXT, { use, target, stop }) };
    const position = queue.waiting.indexOf(ticket) + 1;
    const state = queue.lastState;
    const waitingSeconds = seconds(PLAYTESTS_QUEUE_WAITING_TTL_MS);
    return {
      ...base,
      position,
      ahead: queue.waiting.slice(0, position - 1).map(who),
      holder: queue.holder ? who(queue.holder) : null,
      studio_mode: state ? state.mode : null,
      ...(!queue.holder && state && !isEditSettled(state) ? { studio_note: fill(PLAYTESTS_QUEUE_OUTSIDE_NOTE_TEXT, { target, mode: state.mode, available: state.available.join(', ') || 'none' }) } : {}),
      ...(!state ? { studio_note: fill(PLAYTESTS_QUEUE_UNREADABLE_NOTE_TEXT, { target }) } : {}),
      next: pick
        ? fill(PLAYTESTS_QUEUE_WAITING_PICKED_NEXT_TEXT, { target, ticket: ticket.id, waitingSeconds })
        : fill(PLAYTESTS_QUEUE_WAITING_NEXT_TEXT, { ticket: ticket.id, waitingSeconds }),
    };
  }

  /** @param {*} value @param {boolean} [isError] */
  const json = (value, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError });

  /** A Play-off refusal as the agent gets it, recorded. @param {{refusal: PlayRefusal, decision: DecisionInit}} refused */
  const refusedJson = (refused) => ({ ...refused.refusal, error: decide(refused.decision).forAgent() });

  /** @param {Record<string, *>} args */
  function waitDeadline(args) {
    const requested = Number(args.wait_seconds);
    const waitMs = Number.isFinite(requested) ?Math.min(Math.max(0, requested * 1000), PLAYTESTS_QUEUE_MAX_WAIT_MS) : PLAYTESTS_QUEUE_WAIT_MS;
    return clock.now() + waitMs;
  }

  /** Long-poll until the ticket's turn comes, it ends, or the deadline passes. @param {Ticket} ticket @param {number} deadline */
  async function awaitTurn(ticket, deadline) {
    ticket.polling++;
    try {
      while (ticket.state === 'waiting') {
        await pump(ticket.studio);
        const left = deadline - clock.now();
        if (ticket.state !== 'waiting' || left <= 0 || !tickets.has(ticket.id) || draining) break;
        await nap(Math.min(PLAYTESTS_QUEUE_POLL_MS, left));
      }
    } finally {
      ticket.polling--;
      ticket.seenAt = clock.now();
    }
  }

  /**
   * place_id / universe_id narrow which Studios may be picked; a ticket's own
   * criteria carry over to its later polls.
   * @param {Record<string, *>} args @param {Pick|null|undefined} previous
   * @returns {Pick|{problem: string}}
   */
  function pickCriteria(args, previous) {
    /** @type {Pick} */
    const out = { placeId: null, universeId: null };
    for (const [arg, key] of /** @type {const} */ ([['place_id', 'placeId'], ['universe_id', 'universeId']])) {
      const raw = args[arg];
      if (raw === undefined || raw === null || raw === '') { out[key] = previous?.[key] || null; continue; }
      const value = Number(raw);
      if (!Number.isSafeInteger(value) || value <= 0) return { problem: `${arg} must be a positive integer, got ${JSON.stringify(raw)}.` };
      out[key] = value;
    }
    return out;
  }

  /**
   * The Studio with the shortest wait among those the gateway may pick. With
   * no place_id or universe_id, every candidate must hold the same place.
   * @param {Pick} criteria @returns {Promise<{fullId: string, pick: Pick}|{refusal: Record<string, *>}>}
   */
  async function pickStudio(criteria) {
    const listed = await studio.playtestCandidates();
    const report = (/** @type {Candidate} */ c, excluded = c.excluded) => ({ target_studio_id: c.target_studio_id, name: c.name, place: c.place, ...(excluded ? { excluded } : {}) });
    const wanted = (/** @type {CandidatePlace|null} */ place) => (!criteria.placeId || place?.placeId === criteria.placeId) && (!criteria.universeId || place?.universeId === criteria.universeId);
    const open = listed.filter((c) => !c.excluded && wanted(c.place));
    const states = await Promise.all(open.map((c) => studio.studioState(c.target_studio_id).catch(() => null)));
    const ready = open.map((c, i) => ({ ...c, state: states[i] })).filter((c) => c.state);
    const studios = listed.map((c) => {
      if (c.excluded) return report(c);
      if (!wanted(c.place)) return report(c, 'holds another place than the one asked for');
      return report(c, ready.some((r) => r.target_studio_id === c.target_studio_id) ? null : 'did not report its mode just now');
    });
    const asked = [criteria.placeId && `place ${criteria.placeId}`, criteria.universeId && `universe ${criteria.universeId}`].filter(Boolean).join(' in ');
    const criteriaOut = { ...(criteria.placeId ? { place_id: criteria.placeId } : {}), ...(criteria.universeId ? { universe_id: criteria.universeId } : {}) };
    if (!ready.length) {
      const text = fill(PLAYTESTS_QUEUE_NO_STUDIO_TEXT, { asked: asked ? `has ${asked} open` : 'is open' });
      const d = decide({ rule: 'machines.mode', action: 'refuse', summary: `Refused a playtest pick: no Studio the gateway may pick ${asked ? `has ${asked} open` : 'is open'} and ready`, agentText: text, detail: { studios: studios.length, ...criteriaOut } });
      return { refusal: { ok: false, status: 'refused', reason: 'no_studio', ...criteriaOut, studios, error: d.forAgent() } };
    }
    if (!criteria.placeId && !criteria.universeId && PLAYTESTS_AUTO_PICK_REFUSE_AMBIGUOUS_PLACE) {
      /** @type {Map<number, {place_id: number, universe_id: number, name: string, studios: string[]}>} */
      const placesSeen = new Map();
      for (const c of ready) {
        const place = /** @type {CandidatePlace} */ (c.place);
        const entry = placesSeen.get(place.placeId) || { place_id: place.placeId, universe_id: place.universeId, name: place.name, studios: [] };
        entry.studios.push(c.target_studio_id);
        placesSeen.set(place.placeId, entry);
      }
      if (placesSeen.size > 1) {
        const text = fill(PLAYTESTS_QUEUE_AMBIGUOUS_TEXT, { count: placesSeen.size });
        const d = decide({ constant: 'playtests.PLAYTESTS_AUTO_PICK_REFUSE_AMBIGUOUS_PLACE', action: 'refuse', summary: `Refused a playtest pick: the Studios that may be picked hold ${placesSeen.size} different places`, agentText: text, detail: { places: [...placesSeen.keys()] } });
        return { refusal: { ok: false, status: 'refused', reason: 'ambiguous_place', places: [...placesSeen.values()], error: d.forAgent() } };
      }
    }
    // Ranked only now, after every read, so agents picking at once spread out.
    const ranked = ready.map((c) => {
      const queue = queues.get(c.target_studio_id);
      const queued = (queue?.holder ? 1 : 0) + (queue?.waiting.length || 0);
      // A playtest started outside the queue, or a transition in progress.
      const outside = !queue?.holder && !isEditSettled(c.state);
      return { ...c, queued, outside, ahead: queued + (outside ? 1 : 0) };
    }).sort((a, b) => a.ahead - b.ahead || a.target_studio_id.localeCompare(b.target_studio_id));
    const best = ranked[0];
    const of = ready.length > 1 ? ` - the shortest wait of ${ready.length} eligible Studios` : ' - the only eligible Studio';
    const why = best.ahead === 0
      ? `idle in Edit mode with nobody queued${of}`
      : `${best.queued} queued ahead${best.outside ? `, and in ${best.state?.mode} mode outside the queue` : ''}${of}`;
    decide({ rule: 'machines.mode', action: 'other', machine: machineOf(best.target_studio_id), studio: best.target_studio_id, summary: `Picked ${best.target_studio_id} for a playtest: ${why}`, agentText: why, detail: { candidates: ready.length, ...criteriaOut } });
    return { fullId: best.target_studio_id, pick: { ...criteria, name: best.name, place: /** @type {CandidatePlace} */ (best.place), why } };
  }

  /**
   * wait_for_playtest without a Studio: the gateway picks one, and moves the
   * agent to another if its Studio closes or loses Play while it waits.
   * @param {Record<string, *>} args @param {string} ticketId @param {Ticket|null|undefined} known @param {Ended|Ticket|null|undefined} record
   * @param {TurnOwner|null} owner
   */
  async function waitAnywhere(args, ticketId, known, record, owner) {
    const criteria = pickCriteria(args, record?.pick);
    if ('problem' in criteria) return json({ ok: false, error: criteria.problem }, true);
    const deadline = waitDeadline(args);
    const label = String(args.label ?? record?.label ?? '').trim().slice(0, PLAYTESTS_QUEUE_LABEL_MAX_CHARS);
    /** @type {string[]} */
    const notes = [];
    let ticket = known ?? null;
    if (ticket && label) ticket.label = label;
    if (ticketId && !known) notes.push(`Ticket ${ticketId} ${record ? `had ended (${/** @type {Ended} */ (record).reason})` : 'is not known to this gateway'}; the gateway picked a Studio for you again, with a new ticket.`);
    for (let picks = 0; ; picks++) {
      // A Studio that lost Play for agents ends its tickets; a running playtest keeps its turn.
      if (ticket && ticket.state !== 'playing') refuseIfPlayDisabled(ticket.studio);
      if (ticket && !tickets.has(ticket.id)) {
        notes.push(`Ticket ${ticket.id} on '${ticket.studio}' ended (${ended.get(ticket.id)?.reason}); the gateway picked another Studio for you, with a new ticket.`);
        ticket = null;
      }
      if (!ticket) {
        /** @type {{fullId: string, pick: Pick}|{refusal: Record<string, *>}} */
        let choice;
        if (picks < PLAYTESTS_AUTO_PICK_MAX_MOVES_PER_CALL) choice = await pickStudio(criteria);
        else {
          const text = fill(PLAYTESTS_QUEUE_TOO_MANY_MOVES_TEXT, { moves: PLAYTESTS_AUTO_PICK_MAX_MOVES_PER_CALL });
          const d = decide({ constant: 'playtests.PLAYTESTS_AUTO_PICK_MAX_MOVES_PER_CALL', action: 'refuse', summary: `Stopped moving a waiting agent after ${PLAYTESTS_AUTO_PICK_MAX_MOVES_PER_CALL} moves in one call`, agentText: text });
          choice = { refusal: { ok: false, status: 'refused', reason: 'no_studio', error: d.forAgent() } };
        }
        if ('refusal' in choice) return json({ ...choice.refusal, ...(notes.length ? { notes } : {}) }, true);
        ticket = enqueue(choice.fullId, label, owner);
        ticket.pick = choice.pick;
      }
      await awaitTurn(ticket, deadline);
      if (tickets.has(ticket.id)) return json(describe(ticket, notes));
      const why = ended.get(ticket.id);
      if (!why?.refusal && !why?.closed) return json({ ok: false, status: 'ended', ticket: ticket.id, target_studio_id: ticket.studio, error: `Ticket ${ticket.id} ended: ${why?.reason}. Call wait_for_playtest again without a ticket to be picked a Studio again.` }, true);
    }
  }

  /**
   * wait_for_playtest. owner: the run or MCP session asking, so its turns end when it does.
   * @param {Record<string, *>} [args] @param {{owner?: TurnOwner|null}} [o]
   */
  async function toolWait(args = {}, { owner = null } = {}) {
    const ticketId = String(args.ticket ?? '').trim();
    const known = ticketId ? tickets.get(ticketId) : null;
    if (known) {
      known.usedAt = clock.now();
      if (owner && !known.owner) known.owner = owner;
    }
    const record = known || (ticketId ? ended.get(ticketId) : null);
    const namedStudio = String(args.target_studio_id ?? '').trim();
    if (args.release === true && !namedStudio && !known) {
      if (!ticketId) return json({ ok: false, error: 'release: true needs the ticket to give up.' }, true);
      return json({ ok: true, status: 'released', ticket: ticketId, note: `Nothing to release: ${/** @type {Ended|undefined} */ (record)?.reason || 'the ticket is unknown'}.` });
    }
    // No Studio named and no ticket: the gateway picks one. A ticket it picked
    // for stays in its hands whether or not the agent repeats the Studio.
    const picked = Boolean(record?.pick) && (!namedStudio || namedStudio === record?.studio);
    if (args.release !== true && (picked || (!namedStudio && !record))) return waitAnywhere(args, ticketId, known, record, owner);
    const target = studio.parse(namedStudio || record?.studio);
    if ('problem' in target) {
      decide({ constant: 'tools.TOOLS_REQUIRE_TARGET_STUDIO_ID', action: 'refuse', summary: `Refused wait_for_playtest: no usable target_studio_id ('${namedStudio || '(missing)'}')`, agentText: target.problem, detail: { given: namedStudio } });
      return json({ ok: false, error: `wait_for_playtest could not use that Studio. ${target.problem} Or leave target_studio_id out and the gateway picks one.` }, true);
    }
    if (known && known.studio !== target.fullId) return json({ ok: false, error: `Ticket ${ticketId} is for '${known.studio}', not '${target.fullId}'.` }, true);

    if (args.release === true) {
      if (!ticketId) return json({ ok: false, error: 'release: true needs the ticket to give up.' }, true);
      if (!known) return json({ ok: true, status: 'released', ticket: ticketId, note: `Nothing to release: ${ended.get(ticketId)?.reason || 'the ticket is unknown'}.` });
      const wasPlaying = known.state === 'playing';
      end(known, 'released by its agent');
      pump(target.fullId).catch(() => {});
      return json({ ok: true, status: 'released', ticket: ticketId, ...(wasPlaying ? { note: `'${target.fullId}' is still in Play mode; the next agent's turn starts once it is back in Edit mode. Stop play with start_stop_play if you are done with it.` } : {}) });
    }

    // No turn here could ever be used: say so now, queue nothing, and end a
    // ticket the agent still holds here. Only a running playtest keeps its turn.
    const refused = playRefusal(target.fullId);
    if (refused && known?.state !== 'playing') {
      refuseIfPlayDisabled(target.fullId);
      const dropped = known || ended.get(ticketId)?.refusal ? ticketId : null;
      return json({ ...refusedJson(refused), ...(dropped ? { ticket: dropped, note: `Ticket ${dropped} was dropped: Play was turned off for agents on this Studio, so no turn there can be used.` } : {}) }, true);
    }
    // PLAYTESTS_ONLY_GATEWAY_WINDOWS: never a turn in a window on its Start Page or in the user's own Studio.
    const notOurs = known?.state === 'playing' ? null : studio.windowRefusal?.(target.fullId) ?? null;
    if (notOurs) {
      const value = { ...notOurs.refusal, error: decide(notOurs.decision).forAgent() };
      return json(value, true);
    }

    /** @type {string[]} */
    const notes = [];
    let ticket = known ?? null;
    if (ticketId && !ticket) {
      const why = ended.get(ticketId)?.reason;
      notes.push(`Ticket ${ticketId} ${why ? `had ended (${why})` : 'is not known to this gateway'}; you were queued again at the back with a new ticket.`);
    }
    const label = String(args.label ?? ticket?.label ?? '').trim().slice(0, PLAYTESTS_QUEUE_LABEL_MAX_CHARS);
    if (!ticket) ticket = enqueue(target.fullId, label, owner);
    else if (label) ticket.label = label;

    await awaitTurn(ticket, waitDeadline(args));
    if (!tickets.has(ticket.id)) {
      const why = ended.get(ticket.id);
      if (why?.refusal) return json({ ...why.refusal, ticket: ticket.id, note: `Ticket ${ticket.id} was dropped: Play was turned off for agents on this Studio while you waited, so no turn there can be used.` }, true);
      return json({ ok: false, status: 'ended', ticket: ticket.id, error: `Ticket ${ticket.id} ended: ${why?.reason}. Call wait_for_playtest again without a ticket to queue again.` }, true);
    }
    return json(describe(ticket, notes));
  }

  /**
   * The Play turn on a run_playtest run's own copy, granted at once with no Studio state check (E4: the run just put it
   * in Edit itself): only when nobody holds or waits for a turn there, and Play is allowed there for agents. The turn is
   * the run's (owner), ends with it (endTurnsOf), and others queue behind it as usual. Null: ask wait_for_playtest.
   * @param {string} fullId @param {string} label @param {TurnOwner} owner @returns {{ticket: string}|null}
   */
  function grantOwn(fullId, label, owner) {
    const queue = queues.get(fullId);
    if (queue && (queue.holder || queue.waiting.length)) return null;
    if (playRefusal(fullId) || studio.windowRefusal?.(fullId)) return null;
    const ticket = enqueue(fullId, String(label ?? '').slice(0, PLAYTESTS_QUEUE_LABEL_MAX_CHARS), owner);
    const q = queueFor(fullId);
    q.waiting.splice(q.waiting.indexOf(ticket), 1);
    grant(q, ticket);
    return { ticket: ticket.id };
  }

  /**
   * start_stop_play is observed around every call so a turn advances as soon
   * as Studio takes the transition, not on the watcher's next look.
   * @param {string} fullId @param {boolean} isStart
   */
  function beforePlay(fullId, isStart) {
    const holder = queues.get(fullId)?.holder;
    // A start can take minutes to come up; the turn must not expire meanwhile.
    if (isStart && holder?.state === 'granted') holder.starting = true;
  }

  /** accepted: Studio took the transition. @param {string} fullId @param {boolean} isStart @param {boolean} accepted */
  function afterPlay(fullId, isStart, accepted) {
    const holder = queues.get(fullId)?.holder;
    if (holder) holder.starting = false;
    if (!accepted) return;
    if (isStart && holder?.state === 'granted') startPlaying(holder);
    if (!isStart) {
      if (holder?.state === 'playing') end(holder, 'the playtest ended (play was stopped)');
      pump(fullId).catch(() => {});
    }
  }

  /** Queues by Studio, for the dashboard and close_studio. */
  function summary() {
    return Object.fromEntries([...queues].map(([fullId, queue]) => [fullId, {
      agentPlay: !playRefusal(fullId),
      holder: queue.holder ? { ticket: queue.holder.id, ...who(queue.holder), ...(queue.holder.pick ? { pickedByGateway: true } : {}) } : null,
      waiting: queue.waiting.map((ticket) => ({ ticket: ticket.id, ...who(ticket), ...(ticket.pick ? { pickedByGateway: true } : {}) })),
    }]));
  }

  /** The agent holding a Studio's turn, or null. @param {string} fullId */
  function holderOf(fullId) {
    const h = queues.get(fullId)?.holder;
    return h ? { ticket: h.id, ...who(h), ...(h.pick ? { pickedByGateway: true } : {}) } : null;
  }

  /** Whether the Play turn here is a run_playtest run's own (its warm-up is shorter). @param {string} fullId */
  function heldByRun(fullId) {
    return queues.get(fullId)?.holder?.owner?.kind === 'run';
  }

  const tool = {
    name: 'wait_for_playtest',
    description: fill(PLAYTESTS_QUEUE_DESCRIPTION_TEXT, { grantSeconds: seconds(PLAYTESTS_QUEUE_GRANT_TTL_MS), waitingSeconds: seconds(PLAYTESTS_QUEUE_WAITING_TTL_MS) }),
    inputSchema: {
      type: 'object',
      properties: {
        target_studio_id: { type: 'string', description: 'Machine-prefixed Studio id. Omit to let the gateway pick one.' },
        place_id: { type: 'number', description: 'When the gateway picks: only Studios with this place open. Needed if they hold different places.' },
        universe_id: { type: 'number', description: 'When the gateway picks: only Studios with a place of this universe open.' },
        ticket: { type: 'string', description: 'From your previous answer; omit on the first call.' },
        label: { type: 'string', description: 'Who is waiting and why, shown to agents behind you.' },
        wait_seconds: { type: 'number', description: fill(PLAYTESTS_QUEUE_WAIT_SECONDS_DESCRIPTION_TEXT, { maxSeconds: seconds(PLAYTESTS_QUEUE_MAX_WAIT_MS), defaultSeconds: seconds(PLAYTESTS_QUEUE_WAIT_MS) }) },
        release: { type: 'boolean', description: 'With ticket: leave the queue or give up your turn.' },
      },
      additionalProperties: false,
    },
  };

  return {
    tool, toolWait, grantOwn, beforePlay, afterPlay, summary, holderOf, heldByRun, sweep, refusePlayDisabled, studioGone, endTurnsOf, touch,
    /** Starts the watcher (every PLAYTESTS_QUEUE_POLL_MS). */
    start() {
      if (timer) return;
      const tick = () => { sweep().catch(() => {}); timer = clock.setTimer(tick, PLAYTESTS_QUEUE_POLL_MS); };
      timer = clock.setTimer(tick, PLAYTESTS_QUEUE_POLL_MS);
    },
    /** This ticket waits for a turn or has it. @param {string} id */
    knows: (id) => tickets.has(id),
    /** Before a restart: every long-poll answers "waiting" now. */
    drain() { draining = true; wakeAll(); },
    stop() { if (timer) clock.clearTimer(timer); timer = null; wakeAll(); },
  };
}

/** @typedef {ReturnType<typeof createPlaytestQueue>} PlaytestQueue */
