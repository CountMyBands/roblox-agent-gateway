// Agents sharing one Studio take turns at playtesting: a Studio runs one
// playtest at a time, and an agent that stops someone else's session (or
// starts one over it) wrecks that agent's test. wait_for_playtest puts a
// ticket in the Studio's FIFO queue and long-polls until the ticket is at the
// front AND the Studio is settled in Edit mode; it is then that agent's turn,
// and the turn lasts until the Studio is back in Edit mode.
//
// The queue only coordinates agents that use it: start_stop_play is never
// refused, and nothing is stopped on anyone's behalf. It watches the Studio
// instead - Play coming up is the turn in use, Edit coming back is its end,
// however either happened.
//
// Nothing here trusts an agent to come back: a waiting ticket that stops
// polling is dropped, and a turn that is never started expires.
//
// A Studio whose Play is turned off for agents (studio.playRefusal) has no
// queue: a turn there could never be used, so wait_for_playtest refuses at
// once, and tickets already queued when Play is turned off are ended and
// their agents told on their next poll.

import crypto from "node:crypto";

export const DEFAULT_PLAYTEST_CONFIG = {
  // How long one wait_for_playtest call blocks by default, and at most.
  waitMs: 100_000,
  maxWaitMs: 110_000,
  // How often a waiting call and the watcher re-read Studio state.
  pollMs: 3_000,
  // A waiting ticket nobody has polled for this long loses its place.
  waitingTtlMs: 60_000,
  // A granted turn must be started within this.
  grantTtlMs: 120_000,
};

const ENDED_MEMORY = 200;
const seconds = (ms) => Math.max(0, Math.round(ms / 1000));
const isEditSettled = (state) => state?.mode === "Edit" && state.available.includes("Edit");
const isPlaySettled = (state) => state?.mode === "Play" && ["Client", "Server"].every((dm) => state.available.includes(dm));

// studio: the gateway - parseTargetStudioId, studioState(fullId) and
// optionally playRefusal(fullId) (null, or the refusal to answer with).
export function createPlaytestQueue({ studio, log = () => {}, config = {} }) {
  const settings = { ...DEFAULT_PLAYTEST_CONFIG, ...config };
  const queues = new Map(); // target_studio_id -> { holder, waiting: [ticket], lastState, pumping }
  const tickets = new Map(); // ticket id -> ticket
  const ended = new Map(); // ticket id -> { reason, refusal? }, so a late caller is told
  const playRefusal = (fullId) => studio.playRefusal?.(fullId) || null;
  let wakers = new Set();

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
  const nap = (ms) => new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); wakers.delete(done); resolve(); }
    wakers.add(done);
  });

  function end(ticket, reason, refusal = null) {
    const queue = queues.get(ticket.studio);
    if (queue) {
      if (queue.holder === ticket) queue.holder = null;
      queue.waiting = queue.waiting.filter((entry) => entry !== ticket);
    }
    tickets.delete(ticket.id);
    ended.set(ticket.id, { reason, refusal });
    if (ended.size > ENDED_MEMORY) ended.delete(ended.keys().next().value);
    log({ type: "playtest", targetStudioId: ticket.studio, message: `ticket ${ticket.id}${ticket.label ? ` (${ticket.label})` : ""} ended: ${reason}` });
    wakeAll();
  }

  function grant(queue, ticket) {
    queue.holder = ticket;
    ticket.state = "granted";
    ticket.grantedAt = Date.now();
    log({ type: "playtest", targetStudioId: ticket.studio, message: `granted to ticket ${ticket.id}${ticket.label ? ` (${ticket.label})` : ""}; ${queue.waiting.length} still waiting` });
    wakeAll();
  }

  // Play turned off for agents on a Studio: every ticket that could only ever
  // wait or hold an unusable turn there ends, and says why. A playtest already
  // running is left alone - turning Play off stops nothing. True if it is off.
  function refuseIfPlayDisabled(fullId) {
    const refusal = playRefusal(fullId);
    if (!refusal) return false;
    const queue = queues.get(fullId);
    if (queue) {
      const doomed = [...queue.waiting, ...(queue.holder?.state === "granted" ? [queue.holder] : [])];
      for (const ticket of doomed) end(ticket, "Play was turned off for agents on this Studio", refusal);
      if (!queue.holder && !queue.waiting.length) queues.delete(fullId);
    }
    return true;
  }

  // Run as soon as the gateway's settings change, so long-polls answer now
  // instead of on the watcher's next look.
  function refusePlayDisabled() {
    for (const fullId of [...queues.keys()]) refuseIfPlayDisabled(fullId);
  }

  // Hand the Studio to the next ticket once it is free. One Studio-state read
  // at a time per Studio, however many agents are waiting on it.
  function pump(fullId) {
    if (refuseIfPlayDisabled(fullId)) return Promise.resolve();
    const queue = queues.get(fullId);
    if (!queue || queue.holder || !queue.waiting.length) return Promise.resolve();
    if (queue.pumping) return queue.pumping;
    queue.pumping = (async () => {
      const state = await studio.studioState(fullId).catch(() => null);
      queue.lastState = state;
      if (refuseIfPlayDisabled(fullId)) return;
      if (!queue.holder && queue.waiting.length && isEditSettled(state)) grant(queue, queue.waiting.shift());
    })().finally(() => { queue.pumping = null; });
    return queue.pumping;
  }

  // The watcher: expiries, turns that started or ended out of our sight, and
  // grants for queues whose agents are between polls.
  let sweeping = false;
  async function sweep() {
    if (sweeping) return;
    sweeping = true;
    try {
      const now = Date.now();
      for (const ticket of [...tickets.values()]) {
        if (ticket.state === "waiting" && ticket.polling === 0 && now - ticket.seenAt > settings.waitingTtlMs) {
          end(ticket, `dropped from the queue: not polled for ${seconds(settings.waitingTtlMs)}s`);
        }
      }
      for (const [fullId, queue] of [...queues]) {
        refuseIfPlayDisabled(fullId);
        const holder = queue.holder;
        if (holder && !holder.starting) {
          const state = await studio.studioState(fullId).catch(() => null);
          queue.lastState = state;
          if (queue.holder !== holder || holder.starting) continue;
          if (holder.state === "granted" && isPlaySettled(state)) {
            // Play came up without a start_stop_play we saw finish (a transition
            // that outlived the call, say); the turn is in use either way.
            startPlaying(holder);
          } else if (holder.state === "granted" && Date.now() - holder.grantedAt > settings.grantTtlMs) {
            end(holder, `turn expired: play was not started within ${seconds(settings.grantTtlMs)}s`);
          } else if (holder.state === "playing" && isEditSettled(state)) {
            end(holder, "the playtest ended (Studio is back in Edit mode)");
          }
        }
        if (!queue.holder && queue.waiting.length) await pump(fullId);
        if (!queue.holder && !queue.waiting.length) queues.delete(fullId);
      }
    } finally {
      sweeping = false;
    }
  }
  const timer = setInterval(() => { sweep().catch(() => {}); }, settings.pollMs);
  timer.unref?.();

  function enqueue(fullId, label) {
    const ticket = {
      id: `pt_${crypto.randomBytes(6).toString("hex")}`,
      studio: fullId, label, state: "waiting",
      createdAt: Date.now(), seenAt: Date.now(), grantedAt: null, playingAt: null,
      polling: 0, starting: false,
    };
    tickets.set(ticket.id, ticket);
    queueFor(fullId).waiting.push(ticket);
    log({ type: "playtest", targetStudioId: fullId, message: `ticket ${ticket.id}${label ? ` (${label})` : ""} queued at position ${queueFor(fullId).waiting.length}` });
    return ticket;
  }

  const who = (ticket) => ({ label: ticket.label || null, state: ticket.state, since: new Date(ticket.state === "playing" ? ticket.playingAt : ticket.state === "granted" ? ticket.grantedAt : ticket.createdAt).toISOString() });

  function describe(ticket, notes) {
    const queue = queueFor(ticket.studio);
    const base = { ok: true, status: ticket.state, ticket: ticket.id, target_studio_id: ticket.studio, ...(notes.length ? { notes } : {}) };
    const stop = `stop it with start_stop_play { target_studio_id: '${ticket.studio}', is_start: false } as soon as you are done - your turn ends when the Studio is back in Edit mode, and the next agent's begins`;
    if (ticket.state === "granted") {
      return {
        ...base,
        waiting_behind: queue.waiting.length,
        start_within_seconds: seconds(settings.grantTtlMs - (Date.now() - ticket.grantedAt)),
        next: `YOUR TURN: '${ticket.studio}' is in Edit mode and no other queued agent is playtesting. Start the playtest now with start_stop_play { target_studio_id: '${ticket.studio}', is_start: true }, then ${stop}. If you no longer need it, call wait_for_playtest with release: true and this ticket.`,
      };
    }
    if (ticket.state === "playing") {
      return { ...base, waiting_behind: queue.waiting.length, next: `It is your turn on '${ticket.studio}' and it is in Play mode; ${stop}.` };
    }
    const position = queue.waiting.indexOf(ticket) + 1;
    const state = queue.lastState;
    return {
      ...base,
      position,
      ahead: queue.waiting.slice(0, position - 1).map(who),
      holder: queue.holder ? who(queue.holder) : null,
      studio_mode: state ? state.mode : null,
      ...(!queue.holder && state && !isEditSettled(state) ? { studio_note: `No queued agent holds '${ticket.studio}', but it is in ${state.mode} mode (datamodels: ${state.available.join(", ") || "none"}) - a playtest started outside the queue, by the user or an agent, or a transition in progress. The queue moves once it is back in Edit mode.` } : {}),
      ...(!state ? { studio_note: `Could not read the state of '${ticket.studio}' just now; if it has been closed, stop waiting.` } : {}),
      next: `STILL WAITING: call wait_for_playtest again with ticket '${ticket.id}' to keep your place (it long-polls). A ticket not polled for ${seconds(settings.waitingTtlMs)}s is dropped. Do not start a playtest on this Studio meanwhile.`,
    };
  }

  const json = (value, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError });

  async function toolWait(args = {}) {
    const target = studio.parseTargetStudioId(args.target_studio_id);
    if (target.problem) return json({ ok: false, error: `wait_for_playtest needs a target_studio_id. ${target.problem}` }, true);
    const ticketId = String(args.ticket ?? "").trim();
    const known = ticketId ? tickets.get(ticketId) : null;
    if (known && known.studio !== target.fullId) return json({ ok: false, error: `Ticket ${ticketId} is for '${known.studio}', not '${target.fullId}'.` }, true);

    if (args.release === true) {
      if (!ticketId) return json({ ok: false, error: "release: true needs the ticket to give up." }, true);
      if (!known) return json({ ok: true, status: "released", ticket: ticketId, note: `Nothing to release: ${ended.get(ticketId)?.reason || "the ticket is unknown"}.` });
      const wasPlaying = known.state === "playing";
      end(known, "released by its agent");
      pump(target.fullId).catch(() => {});
      return json({ ok: true, status: "released", ticket: ticketId, ...(wasPlaying ? { note: `'${target.fullId}' is still in Play mode; the next agent's turn starts once it is back in Edit mode. Stop play with start_stop_play if you are done with it.` } : {}) });
    }

    // No turn on this Studio could ever be used: say so now, queue nothing,
    // and end a ticket the agent still holds here. Only a playtest already
    // running keeps its turn.
    const refusal = playRefusal(target.fullId);
    if (refusal && known?.state !== "playing") {
      refuseIfPlayDisabled(target.fullId);
      const dropped = known || ended.get(ticketId)?.refusal ? ticketId : null;
      return json({ ...refusal, ...(dropped ? { ticket: dropped, note: `Ticket ${dropped} was dropped: Play was turned off for agents on this Studio, so no turn there can be used.` } : {}) }, true);
    }

    const notes = [];
    let ticket = known;
    if (ticketId && !ticket) {
      const why = ended.get(ticketId)?.reason;
      notes.push(`Ticket ${ticketId} ${why ? `had ended (${why})` : "is not known to this gateway"}; you were queued again at the back with a new ticket.`);
    }
    const label = String(args.label ?? ticket?.label ?? "").trim().slice(0, 120);
    if (!ticket) ticket = enqueue(target.fullId, label);
    else if (label) ticket.label = label;

    const requested = Number(args.wait_seconds);
    const waitMs = Number.isFinite(requested) ? Math.min(Math.max(0, requested * 1000), settings.maxWaitMs) : settings.waitMs;
    const deadline = Date.now() + waitMs;
    ticket.polling++;
    try {
      while (ticket.state === "waiting") {
        await pump(target.fullId);
        const left = deadline - Date.now();
        if (ticket.state !== "waiting" || left <= 0 || !tickets.has(ticket.id) || draining) break;
        await nap(Math.min(settings.pollMs, left));
      }
    } finally {
      ticket.polling--;
      ticket.seenAt = Date.now();
    }
    if (!tickets.has(ticket.id)) {
      const why = ended.get(ticket.id);
      if (why?.refusal) return json({ ...why.refusal, ticket: ticket.id, note: `Ticket ${ticket.id} was dropped: Play was turned off for agents on this Studio while you waited, so no turn there can be used.` }, true);
      return json({ ok: false, status: "ended", ticket: ticket.id, error: `Ticket ${ticket.id} ended: ${why?.reason}. Call wait_for_playtest again without a ticket to queue again.` }, true);
    }
    return json(describe(ticket, notes));
  }

  function startPlaying(ticket) {
    ticket.state = "playing";
    ticket.playingAt = Date.now();
  }

  // start_stop_play is observed, never refused: the gateway calls these around
  // every one so a turn advances as soon as Studio takes the transition,
  // instead of on the watcher's next look.
  function beforePlay(fullId, isStart) {
    const holder = queues.get(fullId)?.holder;
    // A start can take minutes to come up; the turn must not expire meanwhile.
    if (isStart && holder?.state === "granted") holder.starting = true;
  }

  // accepted means Studio took the transition.
  function afterPlay(fullId, isStart, accepted) {
    const holder = queues.get(fullId)?.holder;
    if (holder) holder.starting = false;
    if (!accepted) return;
    if (isStart && holder?.state === "granted") startPlaying(holder);
    if (!isStart) {
      if (holder?.state === "playing") end(holder, "the playtest ended (play was stopped)");
      pump(fullId).catch(() => {});
    }
  }

  function summary() {
    return Object.fromEntries([...queues].map(([fullId, queue]) => [fullId, {
      agentPlay: !playRefusal(fullId),
      holder: queue.holder ? { ticket: queue.holder.id, ...who(queue.holder) } : null,
      waiting: queue.waiting.map((ticket) => ({ ticket: ticket.id, ...who(ticket) })),
    }]));
  }

  const TOOLS = [{
    name: "wait_for_playtest",
    description: `Queue for a playtest on a Studio that other agents may be using, and wait for your turn. A Studio runs one playtest at a time, so call this BEFORE start_stop_play { is_start: true }: it puts you in that Studio's FIFO queue and long-polls (up to wait_seconds) until you are at the front AND the Studio is settled in Edit mode, then returns status 'granted': it is your turn. Start play within ${seconds(settings.grantTtlMs)}s with start_stop_play { is_start: true }, and stop it with start_stop_play { is_start: false } as soon as you are done - your turn ends when the Studio is back in Edit mode, and the next agent's begins. Status 'waiting' (with your position and who is ahead) means call this again with the same ticket to keep your place; a ticket not polled for ${seconds(settings.waitingTtlMs)}s is dropped. Do not start a playtest on a shared Studio without your turn. release: true with your ticket leaves the queue or gives up a turn you no longer need. A Studio listed with agentPlay: false in list_roblox_studios has Play turned off for agents (start_stop_play disabled for its machine on the gateway's Tools page): this answers status 'refused', reason 'play_disabled' at once and queues nothing - and if Play is turned off while you wait, your next poll answers the same and your ticket is dropped. That is final: do not retry, pick another Studio.`,
    inputSchema: {
      type: "object",
      properties: {
        target_studio_id: { type: "string", description: "The Studio to playtest in, machine-prefixed, from list_roblox_studios (e.g. 'win:<id>')." },
        ticket: { type: "string", description: "Your ticket from an earlier call, to keep your place (or with release: true, to give it up). Omit on the first call." },
        label: { type: "string", description: "Short note on who is waiting and why (e.g. 'combat test for sword PR'), shown to the agents behind you." },
        wait_seconds: { type: "number", description: `How long to block waiting for your turn, 0-${seconds(settings.maxWaitMs)}. Default ${seconds(settings.waitMs)}. 0 just joins (or reports) without waiting.` },
        release: { type: "boolean", description: "With ticket: leave the queue, or give up a turn you no longer need." },
      },
      required: ["target_studio_id"],
      additionalProperties: false,
    },
  }];
  const toolNames = new Set(TOOLS.map((tool) => tool.name));

  async function handleTool(name, args) {
    if (name === "wait_for_playtest") return toolWait(args);
    throw new Error(`Unknown playtest tool '${name}'.`);
  }

  // Before a restart: every long-poll answers "waiting" now, so the agent's
  // next poll reaches the new process instead of being cut off mid-wait.
  let draining = false;
  function drain() { draining = true; wakeAll(); }

  function shutdown() { clearInterval(timer); wakeAll(); }

  return { TOOLS, toolNames, handleTool, beforePlay, afterPlay, summary, drain, shutdown, sweep, refusePlayDisabled };
}
