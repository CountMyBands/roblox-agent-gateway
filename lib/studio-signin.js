// Is Roblox Studio signed in on each machine?
//
// A signed-out Studio opens on its login dialog and never loads the Studio
// MCP plugin, so a window the gateway launches there never connects. On
// 2026-12-03 the Mac's session ended at 04:06 UTC and agents kept opening
// test copies for 20 minutes: eleven windows, each sitting on the login
// dialog until open_place gave up on it as open_without_mcp.
//
// Studio's own log says what happened. Every start logs `login (automatic)
// [start]`, then either `login [end][success]` or, when there is no session
// to resume, `show login dialog [start]`; signing in from that dialog logs
// `login [end][success]` too. So the machine's newest such event, across its
// newest Studio logs, is its sign-in state. Nothing here touches Studio or
// its windows: it reads log files (ps-free `grep` on a Mac, Select-String on
// Windows) through the machine's place host.
//
// A machine is checked at startup, every few minutes, sooner while it is
// signed out (so the alert clears soon after the user signs in), and on
// demand: before a launch there while it is flagged, and when a launch has
// not connected after a few seconds (place-launcher.js).

export const DEFAULT_SIGNIN_CONFIG = {
  // How often every connected machine is checked.
  checkEveryMs: 10 * 60_000,
  // How often a signed-out machine is checked, to clear the alert.
  signedOutCheckEveryMs: 30_000,
  // A check younger than this answers again without asking the machine.
  reuseMs: 10_000,
  // First check after the gateway starts.
  startupDelayMs: 20_000,
};

// What a log line has to say for each event.
const EVENTS = [
  { kind: "dialog", pattern: /StudioKeyEvents\] show login dialog \[start\]/ },
  { kind: "success", pattern: /StudioKeyEvents\] login \[end\]\[success\]/ },
];
const LINE_TIME = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)/;

// The scan scripts' output: `LOG <name>`, optional `PLACE <path>`, then the
// matching log lines. Answers [{ log, place, events: [{ at, kind }] }].
export function parseSignInScan(stdout) {
  const logs = [];
  let current = null;
  for (const raw of String(stdout || "").split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line.startsWith("LOG ")) { current = { log: line.slice(4).trim(), place: null, events: [] }; logs.push(current); continue; }
    if (!current) continue;
    if (line.startsWith("PLACE ")) { current.place = line.slice(6).replace(/^-localPlaceFile\s+/, "").trim() || null; continue; }
    const time = LINE_TIME.exec(line);
    if (!time) continue;
    const event = EVENTS.find((e) => e.pattern.test(line));
    const at = Date.parse(time[1]);
    if (event && Number.isFinite(at)) current.events.push({ at, kind: event.kind });
  }
  return logs;
}

// Studios started together race for the saved session, and the losers open
// on the login dialog while the account is still signed in. On 2026-12-04 at
// 03:25 three test copies started within 5 s on the Mac: the first signed in
// at :42, the other two showed the dialog at :44 and :49, and the Mac was
// flagged signed out (refusing every launch there) though it never was. So a
// dialog is a sign-out only when no other Studio signed in this shortly before
// it; a real expiry right after a sign-in is caught by the next launch.
export const SIGNIN_RACE_MS = 30_000;

// The machine's state from its newest events: { state: "signed_out" |
// "signed_in" | "unknown", at, log, place }.
export function signInStateFrom(logs) {
  const events = [];
  for (const entry of logs || []) {
    for (const event of entry.events || []) events.push({ ...event, log: entry.log, place: entry.place || null });
  }
  // Newest first; a success beats a dialog logged in the same millisecond.
  events.sort((a, b) => b.at - a.at || (a.kind === "success" ? -1 : 0) - (b.kind === "success" ? -1 : 0));
  const latest = events[0];
  if (!latest) return { state: "unknown", at: null, log: null, place: null };
  const decided = (event, state) => ({ state, at: event.at, log: event.log, place: event.place });
  if (latest.kind === "success") return decided(latest, "signed_in");
  // The newest dialogs, back to the first success: did that success come from
  // another Studio starting alongside them?
  const dialogs = [];
  for (const event of events) {
    if (event.kind === "success") {
      const raced = dialogs.every((d) => d.log !== event.log && d.at - event.at <= SIGNIN_RACE_MS);
      return raced ? decided(event, "signed_in") : decided(latest, "signed_out");
    }
    dialogs.push(event);
  }
  return decided(latest, "signed_out");
}

// The one sentence everything shows: launch errors, gateway_status, the alert.
export const signedOutMessage = (machine) => `Studio on ${machine} is signed out: sign in`;

// hostFor(machine) -> { host, label } | { problem } (place-hosts.js; host.scanSignIn()).
// machines() -> names of the machines to check now (enabled and connected).
// onChange({ machine, state, previous }) runs when a machine's state changes.
export function createSignInWatch({ hostFor, machines = () => [], log = () => {}, onChange = () => {}, config = {} }) {
  const settings = { ...DEFAULT_SIGNIN_CONFIG, ...config };
  const states = new Map(); // machine -> { state, at, since, checkedAt, log, place, label, error }
  const running = new Map(); // machine -> promise of the check in progress
  let timer = null;
  let stopped = false;

  async function scan(machine) {
    const reach = hostFor(machine);
    if (reach.problem || typeof reach.host?.scanSignIn !== "function") return null;
    const logs = await reach.host.scanSignIn();
    return { ...signInStateFrom(logs), label: reach.label || machine };
  }

  function record(machine, found) {
    const previous = states.get(machine) || null;
    const now = Date.now();
    // "unknown" (no Studio log yet) never clears a known state.
    const next = found.state === "unknown" && previous ? { ...previous, checkedAt: now, error: null } : {
      state: found.state,
      at: found.at,
      log: found.log,
      place: found.place,
      label: found.label,
      checkedAt: now,
      error: null,
      since: previous?.state === found.state ? previous.since : (found.at || now),
    };
    states.set(machine, next);
    if ((previous?.state || "unknown") !== next.state) {
      const message = next.state === "signed_out" ? `${signedOutMessage(machine)} (Studio showed its login dialog at ${new Date(next.at).toISOString()}${next.log ? `, ${next.log}` : ""})`
        : next.state === "signed_in" ? `Studio on ${machine} is signed in${previous?.state === "signed_out" ? " again" : ""}` : `Studio sign-in on ${machine} is unknown`;
      log({ type: "sign-in", backend: machine, message });
      try { onChange({ machine, state: next, previous }); } catch {}
    }
    return next;
  }

  // Checks a machine now, or answers a check younger than maxAgeMs.
  // Answers its state, or null when it cannot be checked.
  function check(machine, { maxAgeMs = settings.reuseMs } = {}) {
    const known = states.get(machine);
    if (known && Date.now() - known.checkedAt < maxAgeMs) return Promise.resolve(known);
    const pending = running.get(machine);
    if (pending) return pending;
    const promise = (async () => {
      try {
        const found = await scan(machine);
        return found ? record(machine, found) : states.get(machine) || null;
      } catch (e) {
        const current = states.get(machine);
        if (current) current.error = e.message;
        return current || null;
      } finally {
        running.delete(machine);
      }
    })();
    running.set(machine, promise);
    return promise;
  }

  // The sentence to refuse or fail with, or null when the machine is not
  // known to be signed out.
  function problem(machine) {
    return states.get(machine)?.state === "signed_out" ? signedOutMessage(machine) : null;
  }

  // Re-checked first (a recent answer is reused), so a launch right after the
  // user signs in goes ahead.
  async function problemNow(machine) {
    if (states.get(machine)?.state !== "signed_out") return null;
    await check(machine, { maxAgeMs: settings.reuseMs });
    return problem(machine);
  }

  async function tick() {
    if (stopped) return;
    const now = Date.now();
    await Promise.all(machines().map((machine) => {
      const known = states.get(machine);
      const every = known?.state === "signed_out" ? settings.signedOutCheckEveryMs : settings.checkEveryMs;
      return !known || now - known.checkedAt >= every ? check(machine, { maxAgeMs: 0 }) : null;
    }));
  }

  function start() {
    if (timer || stopped) return;
    const first = setTimeout(() => { void tick(); }, settings.startupDelayMs);
    first.unref?.();
    timer = setInterval(() => { void tick(); }, Math.min(settings.signedOutCheckEveryMs, settings.checkEveryMs));
    timer.unref?.();
  }

  function shutdown() { stopped = true; clearInterval(timer); timer = null; }

  // Per machine, for gateway_status and the dashboard.
  function summary() {
    return Object.fromEntries([...states].map(([machine, s]) => [machine, {
      state: s.state,
      ...(s.state === "signed_out" ? { message: signedOutMessage(machine), fix: `Open Roblox Studio on ${s.label || machine} and sign in. The gateway checks again every ${Math.round(settings.signedOutCheckEveryMs / 1000)} s and clears this once Studio has signed in.` } : {}),
      since: s.since ? new Date(s.since).toISOString() : null,
      checkedAt: new Date(s.checkedAt).toISOString(),
      ...(s.log ? { log: s.log } : {}),
      ...(s.error ? { error: s.error } : {}),
    }]));
  }

  // Machines signed out now: [{ machine, label, since, message, fix }].
  function signedOut() {
    const all = summary();
    return [...states].filter(([, s]) => s.state === "signed_out").map(([machine, s]) => ({ machine, label: s.label || machine, since: all[machine].since, message: all[machine].message, fix: all[machine].fix }));
  }

  return { settings, check, problem, problemNow, tick, start, shutdown, summary, signedOut };
}
