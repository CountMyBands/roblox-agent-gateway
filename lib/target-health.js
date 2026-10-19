// Per-Studio circuit breaker. A Studio can accept its MCP connection and then
// never answer a call (still loading, a modal dialog, a busy main thread).
// Without this, every call to it waits out the full timeout and agents keep
// sending more. Here a target that times out is marked unresponsive. Once it
// has timed out quarantineAfter times it is quarantined: calls to it fail fast,
// and a cheap background re-check (with backoff) lifts the quarantine as soon
// as it answers. Any successful call lifts it too.
//
// Nothing here restarts anything: one stuck Studio is that Studio's problem,
// not its machine's.

export const DEFAULT_HEALTH_CONFIG = {
  // The place read in list_roblox_studios, the background re-checks and
  // get_studio_state all use this. A healthy Studio answers in milliseconds.
  probeTimeoutMs: 8_000,
  // Ordinary Studio tool calls. A timeout this long counts as quarantineAfter
  // strikes on its own: the agent has already waited it out once.
  callTimeoutMs: 90_000,
  // Timeouts in a row before calls fail fast. After the first one an
  // immediate re-check settles it either way.
  quarantineAfter: 2,
  // First re-check delay; doubles per failed re-check up to the max.
  quarantineMs: 15_000,
  maxQuarantineMs: 120_000,
  // A machine whose every Studio is quarantined gets its backend restarted at
  // most this often (a ping that fails restarts it regardless).
  allStuckRestartCooldownMs: 10 * 60_000,
};

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

// recheck(fullId, timeoutMs) -> "ok" (it answered), "timeout" (or
// { result: "timeout", error }), or "skipped" (its machine is down or it is
// busy with another call: nothing learned, try again later).
// onQuarantine(fullId) runs when a target enters quarantine; onRejoin(fullId,
// { wasQuarantined }) when an unresponsive target answers again.
export function createTargetHealth({ recheck, log = () => {}, config = {}, onQuarantine = () => {}, onRejoin = () => {} }) {
  const settings = { ...DEFAULT_HEALTH_CONFIG, ...config };
  const entries = new Map(); // fullId -> entry
  let stopped = false;

  function entryFor(fullId) {
    let entry = entries.get(fullId);
    if (!entry) {
      entry = { fullId, strikes: 0, since: null, lastError: null, lastTool: null, quarantined: false, quarantinedAt: null, nextCheckAt: null, backoffMs: settings.quarantineMs, timer: null, checking: null };
      entries.set(fullId, entry);
    }
    return entry;
  }

  function schedule(entry, delayMs) {
    clearTimeout(entry.timer);
    entry.nextCheckAt = Date.now() + delayMs;
    entry.timer = setTimeout(() => { entry.timer = null; void check(entry.fullId); }, delayMs);
    entry.timer.unref?.();
  }

  // A call to this target timed out. severe: it already waited a full call
  // timeout, which is evidence enough on its own.
  function timedOut(fullId, { error, tool, severe = false } = {}) {
    if (stopped) return;
    const entry = entryFor(fullId);
    const first = !entry.since;
    entry.strikes += severe ? settings.quarantineAfter : 1;
    entry.since ||= Date.now();
    entry.lastError = String(error || "timed out").slice(0, 300);
    entry.lastTool = tool || null;
    if (first) log({ type: "health", targetStudioId: fullId, message: `not responding: ${tool ? `'${tool}' ` : ""}${entry.lastError}` });
    if (entry.quarantined) {
      // A failed re-check: wait longer before the next one.
      entry.backoffMs = Math.min(entry.backoffMs * 2, settings.maxQuarantineMs);
      schedule(entry, entry.backoffMs);
    } else if (entry.strikes >= settings.quarantineAfter) {
      entry.quarantined = true;
      entry.quarantinedAt = Date.now();
      entry.backoffMs = settings.quarantineMs;
      log({ type: "health", targetStudioId: fullId, message: `quarantined after ${entry.strikes} timeout(s); calls fail fast, re-checking in ${Math.round(entry.backoffMs / 1000)}s` });
      schedule(entry, entry.backoffMs);
      onQuarantine(fullId);
    } else if (!entry.timer) {
      // One timeout might be a hiccup: confirm right away rather than letting
      // the next agent call find out the slow way.
      schedule(entry, 0);
    }
  }

  // Any answer from the target at all: it is responsive again.
  function succeeded(fullId) {
    const entry = entries.get(fullId);
    if (!entry) return;
    clearTimeout(entry.timer);
    entries.delete(fullId);
    const downFor = Math.round((Date.now() - entry.since) / 1000);
    log({ type: "health", targetStudioId: fullId, message: entry.quarantined ? `answering again after ${downFor}s; quarantine lifted` : `answering again after ${downFor}s` });
    onRejoin(fullId, { wasQuarantined: entry.quarantined });
  }

  async function check(fullId) {
    const entry = entries.get(fullId);
    if (!entry || entry.checking || stopped) return;
    entry.checking = (async () => {
      let outcome;
      try { outcome = await recheck(fullId, settings.probeTimeoutMs); }
      catch (e) { outcome = { result: "timeout", error: e?.message || String(e) }; }
      const result = typeof outcome === "string" ? outcome : outcome?.result;
      if (entries.get(fullId) !== entry || stopped) return;
      if (result === "ok") succeeded(fullId);
      else if (result === "timeout") timedOut(fullId, { error: outcome?.error || `did not answer a re-check within ${Math.round(settings.probeTimeoutMs / 1000)}s`, tool: "re-check" });
      // Nothing learned (its machine is down, or it is busy with a call):
      // try again later without counting it against the Studio.
      else schedule(entry, entry.quarantined ? entry.backoffMs : settings.quarantineMs);
    })().finally(() => { entry.checking = null; });
    return entry.checking;
  }

  // The Studio is no longer listed: nothing to watch.
  function forget(fullId) {
    const entry = entries.get(fullId);
    if (!entry) return;
    clearTimeout(entry.timer);
    entries.delete(fullId);
  }

  // null when the target is callable; otherwise why it is not.
  function blocked(fullId) {
    const entry = entries.get(fullId);
    return entry?.quarantined ? describe(entry) : null;
  }

  function describe(entry) {
    return {
      state: "unresponsive",
      since: iso(entry.since),
      lastError: entry.lastError,
      lastTool: entry.lastTool,
      strikes: entry.strikes,
      quarantined: entry.quarantined,
      ...(entry.quarantined ? { quarantinedUntil: iso(entry.nextCheckAt) } : {}),
    };
  }

  // { state: "ok" } or the unresponsive details.
  function state(fullId) {
    const entry = entries.get(fullId);
    return entry ? describe(entry) : { state: "ok" };
  }

  // The message a fail-fast call returns.
  function message(fullId) {
    const entry = entries.get(fullId);
    if (!entry) return null;
    const until = entry.quarantined && entry.nextCheckAt ? ` Quarantined until ${iso(entry.nextCheckAt)}, when the gateway re-checks it in the background; it rejoins by itself as soon as it answers.` : "";
    return `Studio ${fullId} is not responding: likely loading, a modal dialog, or a busy main thread (unresponsive since ${iso(entry.since)}; last error: ${entry.lastError}).${until} The call was not sent. Other Studios on this machine are unaffected: pick another target_studio_id from list_roblox_studios, or ask the user to check that Studio window.`;
  }

  function summary() {
    return [...entries.values()].map((entry) => ({ targetStudioId: entry.fullId, ...describe(entry) }));
  }

  const unresponsive = (fullId) => entries.has(fullId);

  function shutdown() {
    stopped = true;
    for (const entry of entries.values()) clearTimeout(entry.timer);
  }

  return { settings, timedOut, succeeded, forget, blocked, state, message, summary, unresponsive, check, shutdown };
}
