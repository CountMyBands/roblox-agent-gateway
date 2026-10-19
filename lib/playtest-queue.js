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
//
// An agent may leave the Studio to the gateway: wait_for_playtest without a
// target_studio_id picks the eligible Studio (studio.playtestCandidates) with
// the shortest wait and says which in its answer. Such a ticket keeps its
// place across polls, and is moved to another Studio if its own closes or
// loses Play for agents.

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
// optionally playRefusal(fullId) (null, or the refusal to answer with),
// playtestCandidates() (every open Studio: { target_studio_id, name, place,
// excluded? }) and studioClosed(fullId) (true once it is no longer open).
export function createPlaytestQueue({ studio, log = () => {}, config = {} }) {
  const settings = { ...DEFAULT_PLAYTEST_CONFIG, ...config };
  const queues = new Map(); // target_studio_id -> { holder, waiting: [ticket], lastState, pumping }
  const tickets = new Map(); // ticket id -> ticket
  const ended = new Map(); // ticket id -> { reason, refusal, closed, studio, label, pick }, so a late caller is told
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

  function end(ticket, reason, refusal = null, closed = false) {
    const queue = queues.get(ticket.studio);
    if (queue) {
      if (queue.holder === ticket) queue.holder = null;
      queue.waiting = queue.waiting.filter((entry) => entry !== ticket);
    }
    tickets.delete(ticket.id);
    ended.set(ticket.id, { reason, refusal, closed, studio: ticket.studio, label: ticket.label, pick: ticket.pick || null });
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

  // A Studio whose state could not be read may have been closed. Tickets the
  // gateway picked it for end with it, so their agents are picked another;
  // tickets on a Studio the agent named are left as they always were. True if
  // it is closed.
  async function endIfClosed(fullId, queue) {
    const picked = [...queue.waiting, ...(queue.holder ? [queue.holder] : [])].filter((ticket) => ticket.pick);
    if (!picked.length || !studio.studioClosed) return false;
    if (!await studio.studioClosed(fullId).catch(() => false)) return false;
    for (const ticket of picked) if (tickets.has(ticket.id)) end(ticket, `'${fullId}' is no longer open`, null, true);
    return true;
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
      if (!state && await endIfClosed(fullId, queue)) return;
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
          if (!state) await endIfClosed(fullId, queue);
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
    const pick = ticket.pick;
    const base = {
      ok: true, status: ticket.state, ticket: ticket.id, target_studio_id: ticket.studio,
      ...(pick ? { picked_by: "gateway", picked: { name: pick.name, place: pick.place, why: pick.why, ...(pick.placeId ? { place_id: pick.placeId } : {}), ...(pick.universeId ? { universe_id: pick.universeId } : {}) } } : {}),
      ...(notes.length ? { notes } : {}),
    };
    const use = pick ? `The gateway picked '${ticket.studio}' for you: pass target_studio_id '${ticket.studio}' to start_stop_play, execute_luau, start_video_recording and every other call for this playtest. ` : "";
    const stop = `stop it with start_stop_play { target_studio_id: '${ticket.studio}', is_start: false } as soon as you are done - your turn ends when the Studio is back in Edit mode, and the next agent's begins`;
    if (ticket.state === "granted") {
      return {
        ...base,
        waiting_behind: queue.waiting.length,
        start_within_seconds: seconds(settings.grantTtlMs - (Date.now() - ticket.grantedAt)),
        next: `YOUR TURN: ${use}'${ticket.studio}' is in Edit mode and no other queued agent is playtesting. Start the playtest now with start_stop_play { target_studio_id: '${ticket.studio}', is_start: true }, then ${stop}. If you no longer need it, call wait_for_playtest with release: true and this ticket.`,
      };
    }
    if (ticket.state === "playing") {
      return { ...base, waiting_behind: queue.waiting.length, next: `${use}It is your turn on '${ticket.studio}' and it is in Play mode; ${stop}.` };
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
      next: pick
        ? `STILL WAITING on '${ticket.studio}', which the gateway picked for you: call wait_for_playtest again with ticket '${ticket.id}' to keep your place (it long-polls; target_studio_id may be left out). If this Studio closes or Play is turned off for agents there, the gateway moves you to another one, so always use the target_studio_id of the latest answer. A ticket not polled for ${seconds(settings.waitingTtlMs)}s is dropped. Do not start a playtest anywhere meanwhile.`
        : `STILL WAITING: call wait_for_playtest again with ticket '${ticket.id}' to keep your place (it long-polls). A ticket not polled for ${seconds(settings.waitingTtlMs)}s is dropped. Do not start a playtest on this Studio meanwhile.`,
    };
  }

  const json = (value, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError });

  async function toolWait(args = {}) {
    const ticketId = String(args.ticket ?? "").trim();
    const known = ticketId ? tickets.get(ticketId) : null;
    const record = known || (ticketId ? ended.get(ticketId) : null);
    const named = String(args.target_studio_id ?? "").trim();
    if (args.release === true && !named && !known) {
      if (!ticketId) return json({ ok: false, error: "release: true needs the ticket to give up." }, true);
      return json({ ok: true, status: "released", ticket: ticketId, note: `Nothing to release: ${record?.reason || "the ticket is unknown"}.` });
    }
    // No Studio named and no ticket: the gateway picks one. A ticket it picked
    // for stays in its hands whether or not the agent repeats the Studio it
    // was given; any other ticket knows its own Studio.
    const picked = Boolean(record?.pick) && (!named || named === record.studio);
    if (args.release !== true && (picked || (!named && !record))) return waitAnywhere(args, ticketId, known, record);
    const target = studio.parseTargetStudioId(named || record?.studio);
    if (target.problem) return json({ ok: false, error: `wait_for_playtest could not use that Studio. ${target.problem} Or leave target_studio_id out and the gateway picks one.` }, true);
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

    await awaitTurn(ticket, waitDeadline(args));
    if (!tickets.has(ticket.id)) {
      const why = ended.get(ticket.id);
      if (why?.refusal) return json({ ...why.refusal, ticket: ticket.id, note: `Ticket ${ticket.id} was dropped: Play was turned off for agents on this Studio while you waited, so no turn there can be used.` }, true);
      return json({ ok: false, status: "ended", ticket: ticket.id, error: `Ticket ${ticket.id} ended: ${why?.reason}. Call wait_for_playtest again without a ticket to queue again.` }, true);
    }
    return json(describe(ticket, notes));
  }

  function waitDeadline(args) {
    const requested = Number(args.wait_seconds);
    const waitMs = Number.isFinite(requested) ? Math.min(Math.max(0, requested * 1000), settings.maxWaitMs) : settings.waitMs;
    return Date.now() + waitMs;
  }

  // Long-poll until the ticket's turn comes, it ends, or the deadline passes.
  async function awaitTurn(ticket, deadline) {
    ticket.polling++;
    try {
      while (ticket.state === "waiting") {
        await pump(ticket.studio);
        const left = deadline - Date.now();
        if (ticket.state !== "waiting" || left <= 0 || !tickets.has(ticket.id) || draining) break;
        await nap(Math.min(settings.pollMs, left));
      }
    } finally {
      ticket.polling--;
      ticket.seenAt = Date.now();
    }
  }

  // place_id / universe_id narrow which Studios may be picked; a ticket's
  // own criteria carry over to its later polls.
  function pickCriteria(args, previous) {
    const out = {};
    for (const [arg, key] of [["place_id", "placeId"], ["universe_id", "universeId"]]) {
      const raw = args[arg];
      if (raw === undefined || raw === null || raw === "") { out[key] = previous?.[key] || null; continue; }
      const value = Number(raw);
      if (!Number.isSafeInteger(value) || value <= 0) return { problem: `${arg} must be a positive integer, got ${JSON.stringify(raw)}.` };
      out[key] = value;
    }
    return out;
  }

  // The Studio with the shortest wait among those the gateway may pick: none
  // ahead (idle in Edit mode with nobody queued) first, then the fewest ahead.
  // Without a place_id or universe_id, every candidate must hold the same
  // place - an agent is never handed another game by guesswork.
  async function pickStudio(criteria) {
    const listed = await studio.playtestCandidates();
    const report = (candidate, excluded = candidate.excluded) => ({ target_studio_id: candidate.target_studio_id, name: candidate.name, place: candidate.place, ...(excluded ? { excluded } : {}) });
    const wanted = (place) => (!criteria.placeId || place?.placeId === criteria.placeId) && (!criteria.universeId || place?.universeId === criteria.universeId);
    const open = listed.filter((candidate) => !candidate.excluded && wanted(candidate.place));
    const states = await Promise.all(open.map((candidate) => studio.studioState(candidate.target_studio_id).catch(() => null)));
    const ready = open.map((candidate, i) => ({ ...candidate, state: states[i] })).filter((candidate) => candidate.state);
    const studios = listed.map((candidate) => {
      if (candidate.excluded) return report(candidate);
      if (!wanted(candidate.place)) return report(candidate, "holds another place than the one asked for");
      return report(candidate, ready.some((r) => r.target_studio_id === candidate.target_studio_id) ? null : "did not report its mode just now");
    });
    const asked = [criteria.placeId && `place ${criteria.placeId}`, criteria.universeId && `universe ${criteria.universeId}`].filter(Boolean).join(" in ");
    const criteriaOut = { ...(criteria.placeId ? { place_id: criteria.placeId } : {}), ...(criteria.universeId ? { universe_id: criteria.universeId } : {}) };
    if (!ready.length) {
      return { refusal: {
        ok: false, status: "refused", reason: "no_studio", ...criteriaOut, studios,
        error: `No Studio the gateway may pick ${asked ? `has ${asked} open` : "is open"} and ready for an agent playtest (see studios for why each was passed over). Nothing was queued; polling again will not help until that changes. If the place is not open anywhere, open it with open_place on a machine whose Studios agents may playtest in, or ask the user. Do not fall back to a Studio kept out of automatic picks unless the user told you to use it.`,
      } };
    }
    if (!criteria.placeId && !criteria.universeId) {
      const places = new Map();
      for (const candidate of ready) {
        const entry = places.get(candidate.place.placeId) || { place_id: candidate.place.placeId, universe_id: candidate.place.universeId, name: candidate.place.name, studios: [] };
        entry.studios.push(candidate.target_studio_id);
        places.set(candidate.place.placeId, entry);
      }
      if (places.size > 1) {
        return { refusal: {
          ok: false, status: "refused", reason: "ambiguous_place", places: [...places.values()],
          error: `The Studios the gateway may pick hold ${places.size} different places, so it will not guess which game you mean. Call wait_for_playtest again with the place_id (or universe_id) of the game you are testing. Nothing was queued.`,
        } };
      }
    }
    // Ranked only now, after every read, so agents picking at once spread out.
    const ranked = ready.map((candidate) => {
      const queue = queues.get(candidate.target_studio_id);
      const queued = (queue?.holder ? 1 : 0) + (queue?.waiting.length || 0);
      // A playtest started outside the queue, or a transition in progress.
      const outside = !queue?.holder && !isEditSettled(candidate.state);
      return { ...candidate, queued, outside, ahead: queued + (outside ? 1 : 0) };
    }).sort((a, b) => a.ahead - b.ahead || a.target_studio_id.localeCompare(b.target_studio_id));
    const best = ranked[0];
    const of = ready.length > 1 ? ` - the shortest wait of ${ready.length} eligible Studios` : " - the only eligible Studio";
    const why = best.ahead === 0
      ? `idle in Edit mode with nobody queued${of}`
      : `${best.queued} queued ahead${best.outside ? `, and in ${best.state.mode} mode outside the queue` : ""}${of}`;
    return { fullId: best.target_studio_id, pick: { ...criteria, name: best.name, place: best.place, why } };
  }

  // wait_for_playtest without a Studio: the gateway picks one, and moves the
  // agent to another if its Studio closes or loses Play while it waits.
  async function waitAnywhere(args, ticketId, known, record) {
    const criteria = pickCriteria(args, record?.pick);
    if (criteria.problem) return json({ ok: false, error: criteria.problem }, true);
    const deadline = waitDeadline(args);
    const label = String(args.label ?? record?.label ?? "").trim().slice(0, 120);
    const notes = [];
    let ticket = known;
    if (ticket && label) ticket.label = label;
    if (ticketId && !known) notes.push(`Ticket ${ticketId} ${record ? `had ended (${record.reason})` : "is not known to this gateway"}; the gateway picked a Studio for you again, with a new ticket.`);
    for (let picks = 0; ; picks++) {
      // A Studio that lost Play for agents ends its tickets; a playtest
      // already running keeps its turn.
      if (ticket && ticket.state !== "playing") refuseIfPlayDisabled(ticket.studio);
      if (ticket && !tickets.has(ticket.id)) {
        notes.push(`Ticket ${ticket.id} on '${ticket.studio}' ended (${ended.get(ticket.id)?.reason}); the gateway picked another Studio for you, with a new ticket.`);
        ticket = null;
      }
      if (!ticket) {
        const choice = picks < 3 ? await pickStudio(criteria) : { refusal: { ok: false, status: "refused", reason: "no_studio", error: "The gateway had to move you between Studios three times in one call. Nothing is queued now; call wait_for_playtest again." } };
        if (choice.refusal) return json({ ...choice.refusal, ...(notes.length ? { notes } : {}) }, true);
        ticket = enqueue(choice.fullId, label);
        ticket.pick = choice.pick;
      }
      await awaitTurn(ticket, deadline);
      if (tickets.has(ticket.id)) return json(describe(ticket, notes));
      const why = ended.get(ticket.id);
      if (!why?.refusal && !why?.closed) return json({ ok: false, status: "ended", ticket: ticket.id, target_studio_id: ticket.studio, error: `Ticket ${ticket.id} ended: ${why?.reason}. Call wait_for_playtest again without a ticket to be picked a Studio again.` }, true);
    }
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
      holder: queue.holder ? { ticket: queue.holder.id, ...who(queue.holder), ...(queue.holder.pick ? { pickedByGateway: true } : {}) } : null,
      waiting: queue.waiting.map((ticket) => ({ ticket: ticket.id, ...who(ticket), ...(ticket.pick ? { pickedByGateway: true } : {}) })),
    }]));
  }

  const TOOLS = [{
    name: "wait_for_playtest",
    description: `Queue for a playtest on a Studio that other agents may be using, and wait for your turn. A Studio runs one playtest at a time, so call this BEFORE start_stop_play { is_start: true }: it puts you in that Studio's FIFO queue and long-polls (up to wait_seconds) until you are at the front AND the Studio is settled in Edit mode, then returns status 'granted': it is your turn. Start play within ${seconds(settings.grantTtlMs)}s with start_stop_play { is_start: true }, and stop it with start_stop_play { is_start: false } as soon as you are done - your turn ends when the Studio is back in Edit mode, and the next agent's begins. Status 'waiting' (with your position and who is ahead) means call this again with the same ticket to keep your place; a ticket not polled for ${seconds(settings.waitingTtlMs)}s is dropped. Do not start a playtest on a shared Studio without your turn. release: true with your ticket leaves the queue or gives up a turn you no longer need. A Studio listed with agentPlay: false in list_roblox_studios has Play turned off for agents (start_stop_play disabled for its machine on the gateway's Tools page): this answers status 'refused', reason 'play_disabled' at once and queues nothing - and if Play is turned off while you wait, your next poll answers the same and your ticket is dropped. That is final: do not retry, pick another Studio. LEAVE target_studio_id OUT to let the gateway pick the Studio: it chooses among open Studios that are answering, allow agent Play, are not kept out of automatic picks (a machine set to "autoPick": false in the gateway's config, such as the user's own), and hold the place you ask for with place_id or universe_id - without either, only when every such Studio holds the same place (otherwise it answers status 'refused', reason 'ambiguous_place' with the places to choose from). It takes the shortest wait: a Studio idle in Edit mode with nobody queued, then the shortest queue. Every answer then carries the picked Studio's target_studio_id - use exactly that id for start_stop_play, execute_luau, start_video_recording and everything else in the playtest. Keep polling with just the ticket; if that Studio closes or loses agent Play while you wait, the gateway moves you to another and the answer's target_studio_id changes. Status 'refused', reason 'no_studio' means no Studio fits: nothing was queued. Never playtest on a Studio kept out of automatic picks unless the user told you to.`,
    inputSchema: {
      type: "object",
      properties: {
        target_studio_id: { type: "string", description: "The Studio to playtest in, machine-prefixed, from list_roblox_studios (e.g. 'win:<id>'). Leave out to have the gateway pick one (see place_id); the answer names the Studio it picked." },
        place_id: { type: "number", description: "Without target_studio_id: only pick a Studio with this place open. Needed when the pickable Studios hold more than one place." },
        universe_id: { type: "number", description: "Without target_studio_id: only pick a Studio with a place of this universe (game) open." },
        ticket: { type: "string", description: "Your ticket from an earlier call, to keep your place (or with release: true, to give it up). Omit on the first call." },
        label: { type: "string", description: "Short note on who is waiting and why (e.g. 'combat test for sword PR'), shown to the agents behind you." },
        wait_seconds: { type: "number", description: `How long to block waiting for your turn, 0-${seconds(settings.maxWaitMs)}. Default ${seconds(settings.waitMs)}. 0 just joins (or reports) without waiting.` },
        release: { type: "boolean", description: "With ticket: leave the queue, or give up a turn you no longer need." },
      },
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
