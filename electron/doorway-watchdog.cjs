// The doorway's watchdog. The doorway (lib/doorway.mjs) is a separate,
// detached node process, so the app can outlive it: on 2026-12-04 a
// machine-wide crash killed it and nothing served the public ports until
// someone relaunched it by hand. The app checks it on the tray's 5 s timer and
// starts a new one when it has gone.
//
// A doorway counts as gone when /__doorway does not answer and either its
// process has exited, or it has stayed silent for `silentChecks` checks in a
// row (a hung process, or one whose pid now belongs to something else). The
// watchdog never kills anything: a respawn into a port that is still held just
// fails, and failures are retried with backoff and reported.
//
// options:
//   health()      -> { pid, ... } when /__doorway answers, else null
//   isAlive(pid)  -> whether that process still exists
//   respawn()     -> true once a doorway answers again (main.cjs: ensureDoorway)
//   log(message)
//   onChange(snapshot) when the state changes (up / down / respawning / failed)
//   backoffMs     waits between failed respawns; the last one repeats
//   silentChecks  failed checks before a live-but-silent doorway counts as gone
//   now()         clock, for tests

const DEFAULT_BACKOFF_MS = [5_000, 15_000, 30_000, 60_000];

function defaultIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === "EPERM"; }
}

function createDoorwayWatchdog(options) {
  const {
    health,
    respawn,
    isAlive = defaultIsAlive,
    log = () => {},
    onChange = () => {},
    backoffMs = DEFAULT_BACKOFF_MS,
    silentChecks = 3,
    now = Date.now,
  } = options;

  let state = "up";
  let pid = options.pid ?? null;
  let since = now();
  let misses = 0;
  let failures = 0;
  let nextAttemptAt = 0;
  let lastError = null;
  let deaths = 0;
  let respawns = 0;
  let running = null; // the check in progress; overlapping calls share it

  const snapshot = () => ({ state, pid, since, failures, nextAttemptAt: state === "failed" ? nextAttemptAt : null, lastError, deaths, respawns });

  function setState(next, why = null) {
    lastError = why;
    if (next === state) return;
    state = next;
    since = now();
    onChange(snapshot());
  }

  async function safeHealth() {
    try { return await health(); } catch { return null; }
  }

  async function runCheck() {
    const answer = await safeHealth();
    if (answer) {
      if (state !== "up") log(`Doorway answering again (pid ${answer.pid ?? "?"}) without a respawn from this app.`);
      else if (pid && answer.pid && answer.pid !== pid) log(`Doorway is now pid ${answer.pid} (was ${pid}).`);
      pid = answer.pid ?? pid;
      misses = 0;
      failures = 0;
      setState("up");
      return snapshot();
    }

    misses++;
    const alive = pid ? isAlive(pid) : false;
    if (state === "up") {
      if (alive && misses < silentChecks) {
        if (misses === 1) log(`Doorway (pid ${pid}) did not answer; its process is still running, checking again.`);
        return snapshot();
      }
      deaths++;
      log(alive
        ? `Doorway (pid ${pid}) has not answered for ${misses} checks; starting a new one.`
        : `Doorway died${pid ? ` (pid ${pid} has exited)` : ""}; nothing serves the public ports. Starting a new one.`);
      setState("down", alive ? "not answering" : "process exited");
    }
    if (now() < nextAttemptAt) return snapshot();

    const started = now();
    setState("respawning", lastError);
    let ok = false;
    let why = null;
    try { ok = Boolean(await respawn()); }
    catch (error) { why = error.message; }
    const tookMs = now() - started;
    if (ok) {
      const after = await safeHealth();
      pid = after?.pid ?? null;
      misses = 0;
      failures = 0;
      nextAttemptAt = 0;
      respawns++;
      log(`Doorway respawned in ${tookMs} ms (pid ${pid ?? "?"}).`);
      setState("up");
    } else {
      failures++;
      const waitMs = backoffMs[Math.min(failures - 1, backoffMs.length - 1)];
      nextAttemptAt = now() + waitMs;
      log(`Doorway respawn failed (attempt ${failures}${why ? `: ${why}` : ""}); trying again in ${Math.round(waitMs / 1000)} s.`);
      setState("failed", why || "respawn failed");
    }
    return snapshot();
  }

  // One check at a time: a call while one runs gets that check's result.
  function check() {
    if (!running) running = runCheck().finally(() => { running = null; });
    return running;
  }

  return { check, snapshot, get state() { return state; } };
}

module.exports = { createDoorwayWatchdog, defaultIsAlive, DEFAULT_BACKOFF_MS };
