// open_place: agents open a Studio place themselves, on any machine, without
// ever opening the same place twice.
//
// The failure this exists to prevent: a place whose Studio MCP connection is
// off is invisible in list_roblox_studios, so an agent that only looks there
// opens it again, still cannot see it, and opens it again. Here a launch only
// happens when the place is neither listed NOR running as a Studio process on
// that machine, and every launch is recorded (pid included, persisted to
// launches.json) so a window the gateway opened is recognised even when its
// command line does not name the place. A window that is open without MCP
// gets one terminal answer - open_without_mcp - and only the user can fix it.
//
// On top of that: one decision per (machine, place) at a time, and a
// cooldown after a launch that never connected, so a window that crashes or
// never comes up is not launched again and again.

import fs from "node:fs";
import path from "node:path";

import { fetchWithCause } from "./fetch-failure.js";
import { isTestCopyFile } from "./place-hosts.js";
import { signedOutMessage } from "./studio-signin.js";

export const DEFAULT_OPEN_PLACE_CONFIG = {
  // How long one open_place call blocks by default, and at most.
  waitMs: 100_000,
  maxWaitMs: 110_000,
  // How often a starting window is checked for.
  pollMs: 3_000,
  // A window not listed in MCP this long after it started has MCP off.
  connectTimeoutMs: 180_000,
  // How long a launch may take to show up as a new Studio process.
  identifyTimeoutMs: 45_000,
  identifyPollMs: 1_500,
  // After a launch that never connected, the place is not relaunched for this long.
  relaunchCooldownMs: 10 * 60_000,
  // A launch not connected this long is checked for Studio's login dialog
  // (lib/studio-signin.js), and again this often until it connects.
  signInCheckAfterMs: 8_000,
  signInCheckEveryMs: 15_000,
  // Two Studios started on one machine this close together race for the
  // saved Roblox session, and the loser logs the account out for every
  // Studio there (lib/studio-signin.js). So a launch waits until this long
  // after the machine's previous one.
  launchGapMs: 15_000,
};

const HOUR = 60 * 60_000;
const RECORD_TTL_MS = 24 * HOUR;
const RECORD_LIMIT = 300;
// "closed": close_studio ended the window; the place may be opened again at once.
const TERMINAL = new Set(["connected", "open_without_mcp", "failed", "closed"]);
const seconds = (ms) => Math.max(0, Math.round(ms / 1000));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const positiveInt = (value) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const isWindowsPath = (file) => /^[A-Za-z]:\\/.test(file);
const normalizeFile = (file) => isWindowsPath(file) ? file.replace(/\//g, "\\").toLowerCase() : file;
const baseName = (file) => String(file).split(/[\\/]/).pop();

export async function lookupUniverse(placeId) {
  const response = await fetchWithCause(`https://apis.roblox.com/universes/v1/places/${placeId}/universe`, { signal: AbortSignal.timeout(10_000) });
  if (response.status === 404 || response.status === 400) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = await response.json();
  return positiveInt(body?.universeId);
}

// studio: the gateway - findOpenStudio(machine, spec, { skip }) -> { target_studio_id, name } | null;
// skip(target_studio_id) leaves out listed windows that must not count.
// hostFor(machine) -> { host, label } | { problem } (see place-hosts.js).
// onConnected(target_studio_id): a window the gateway launched (not a test
// copy) has connected for the first time; close_studio's undo baseline is
// taken then (setUndoBaseline).
// signIn: lib/studio-signin.js's watch, or null. With it, launches on a
// machine whose Studio is signed out are refused, and a launch that opens on
// the login dialog fails within seconds with that reason instead of waiting
// out connectTimeoutMs.
//
// A test copy the gateway launched that never connects (open_without_mcp,
// signed out) is closed and its file deleted, so broken windows do not pile
// up on the playtest machine. Any other window is left for the user.
export function createPlaceLauncher({ studio, hostFor, dataRoot, log = () => {}, config = {}, findUniverse = lookupUniverse, onConnected = () => {}, signIn = null }) {
  const settings = { ...DEFAULT_OPEN_PLACE_CONFIG, ...config };
  const file = path.join(dataRoot, "launches.json");
  let records = [];
  try { records = JSON.parse(fs.readFileSync(file, "utf8")).records || []; } catch {}
  const deciding = new Map(); // key -> promise of a decision
  const watches = new Map(); // key -> { record, promise }
  const machineLocks = new Map(); // machine -> tail of its launch chain
  const universes = new Map();
  let draining = false;
  let stopped = false;
  let wakers = new Set();

  // A window close_studio ended. Its machine's MCP proxy can list it for a
  // few seconds more, and that listing must never pass for the place being open.
  const isClosed = (targetStudioId) => records.some((r) => r.outcome === "closed" && r.targetStudioId === targetStudioId);
  const findOpen = (machine, spec) => studio.findOpenStudio(machine, spec, { skip: isClosed });

  function save() {
    const cutoff = Date.now() - RECORD_TTL_MS;
    records = records.filter((r) => r.launchedAt > cutoff || !TERMINAL.has(r.outcome)).slice(-RECORD_LIMIT);
    try {
      fs.writeFileSync(`${file}.tmp`, `${JSON.stringify({ records }, null, 2)}\n`);
      fs.renameSync(`${file}.tmp`, file);
    } catch (e) {
      log({ type: "open-place", message: `could not save launches.json: ${e.message}` });
    }
  }

  const wakeAll = () => { const current = wakers; wakers = new Set(); for (const wake of current) wake(); };
  const nap = (ms) => new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); wakers.delete(done); resolve(); }
    wakers.add(done);
  });

  // ------------------------------------------------------------ inputs

  function parseSpec(args = {}) {
    const machine = String(args.machine ?? "").trim();
    if (!machine) return { error: "open_place needs machine: the machine name from list_roblox_studios (e.g. 'win')." };
    const hasPlace = args.place_id !== undefined && args.place_id !== null && args.place_id !== "";
    const hasFile = typeof args.file === "string" && args.file.trim() !== "";
    if (hasPlace === hasFile) return { error: "open_place needs exactly one of place_id (a published place) or file (an absolute .rbxl/.rbxlx path on that machine)." };
    if (hasPlace) {
      const placeId = positiveInt(args.place_id);
      if (!placeId) return { error: `place_id must be a positive integer, got '${args.place_id}'.` };
      const hasUniverse = args.universe_id !== undefined && args.universe_id !== null && args.universe_id !== "";
      const universeId = hasUniverse ? positiveInt(args.universe_id) : null;
      if (hasUniverse && !universeId) return { error: `universe_id must be a positive integer, got '${args.universe_id}'.` };
      return { machine, placeId, universeId };
    }
    const filePath = args.file.trim();
    if (/[\0\r\n"]/.test(filePath)) return { error: "file contains characters a path cannot." };
    if (!isWindowsPath(filePath) && !filePath.startsWith("/")) return { error: `file must be an absolute path on that machine (e.g. 'C:\\Users\\me\\Game.rbxl' or '/Users/me/Game.rbxl'), got '${filePath}'.` };
    if (!/\.rbxlx?$/i.test(filePath)) return { error: "file must be a place file ending in .rbxl or .rbxlx." };
    return { machine, file: filePath };
  }

  const keyOf = (spec) => spec.file ? `${spec.machine}|file:${normalizeFile(spec.file)}` : `${spec.machine}|place:${spec.placeId}`;
  const placeOf = (spec) => spec.file ? { file: spec.file } : { place_id: spec.placeId, ...(spec.universeId ? { universe_id: spec.universeId } : {}) };
  const describePlace = (spec) => spec.file ? `'${baseName(spec.file)}'` : `place ${spec.placeId}`;

  // Is this Studio process showing this place?
  function processMatches(proc, spec) {
    if (spec.placeId) return proc.placeId === spec.placeId;
    const wanted = normalizeFile(spec.file);
    if (proc.file && normalizeFile(proc.file) === wanted) return true;
    // Windows titles a file window "<full path> - ... - Roblox Studio".
    return Boolean(proc.title) && normalizeFile(proc.title).startsWith(`${wanted} - `);
  }

  // ------------------------------------------------------------ records

  const latest = (key) => { for (let i = records.length - 1; i >= 0; i--) if (records[i].key === key) return records[i]; return null; };
  // When the gateway last launched a Studio on this machine (0: never), from
  // the records, so it holds across a restart too.
  const lastLaunchOn = (machine) => { for (let i = records.length - 1; i >= 0; i--) if (records[i].machine === machine && records[i].launched) return records[i].launchedAt || 0; return 0; };

  function addRecord(fields) {
    const record = { ...fields, outcome: fields.outcome || "starting", outcomeAt: null, message: null };
    records.push(record);
    save();
    return record;
  }

  function settle(record, outcome, message, extra = {}) {
    Object.assign(record, { outcome, outcomeAt: Date.now(), message, ...extra });
    save();
    log({ type: "open-place", backend: record.machine, ...(record.targetStudioId ? { targetStudioId: record.targetStudioId } : {}), message: `${record.key}: ${outcome}${message ? ` - ${message}` : ""}` });
    if (outcome === "connected" && record.launched && !record.testCopy && record.targetStudioId && record.undoBaseline === undefined) {
      try { onConnected(record.targetStudioId); } catch {}
    }
    return record;
  }

  // ------------------------------------------------------------ answers

  function answer(status, spec, fields = {}) {
    const isError = status === "refused" || status === "failed" || status === "open_without_mcp";
    return { ok: !isError, status, machine: spec.machine, place: placeOf(spec), ...fields };
  }

  const connected = (spec, listed) => answer("connected", spec, {
    target_studio_id: listed.target_studio_id,
    name: listed.name,
    message: `${describePlace(spec)} is open on '${spec.machine}' and connected. Use target_studio_id for every Studio tool call.`,
  });

  const withoutMcp = (spec, label, pid) => answer("open_without_mcp", spec, {
    pid,
    message: `${describePlace(spec)} is open in Roblox Studio on '${spec.machine}' (${label}${pid ? `, pid ${pid}` : ""}), but it is not connected to Studio MCP, so no agent can reach it. Usually MCP is off in that window; it can also be stuck on a dialog (no access to this place, sign-in, an update prompt). Only the user can fix this: ask them to look at that Studio window and turn MCP on. Do not call open_place for this place again and do not open Studio any other way - the gateway will not open a second window, and this answer will not change until the user acts.`,
  });

  function fromRecord(spec, label, record) {
    if (record.outcome === "connected") return connected(spec, { target_studio_id: record.targetStudioId, name: record.name });
    if (record.outcome === "open_without_mcp") return withoutMcp(spec, label, record.pid);
    if (record.outcome === "failed" && record.signedOut) return answer("failed", spec, { pid: record.pid, signed_out: true, message: record.message });
    if (record.outcome === "failed" && record.closedByGateway) return answer("failed", spec, { pid: record.pid, closed: true, message: `${describePlace(spec)} on '${spec.machine}' never connected to Studio MCP (${record.message}) You may open one new copy; if that fails the same way, stop and tell the user.` });
    if (record.outcome === "failed") return answer("failed", spec, { pid: record.pid, message: `${record.message} Tell the user; do not retry open_place for this place.` });
    return answer("starting", spec, {
      pid: record.pid,
      elapsed_seconds: seconds(Date.now() - (record.startedAt || record.launchedAt)),
      message: `Studio is starting ${describePlace(spec)} on '${spec.machine}' but it is not connected yet. Call open_place again with the same arguments to keep waiting - it never opens a second window.`,
    });
  }

  // ------------------------------------------------------------ abandoning

  const sameFile = (a, b) => Boolean(a) && Boolean(b) && String(a).replace(/\\/g, "/").toLowerCase() === String(b).replace(/\\/g, "/").toLowerCase();

  // A test copy the gateway launched that will never connect: end its Studio
  // (only while that pid still has this copy open: pids get reused) and
  // delete the file. Never any other window.
  async function closeAbandoned(record, host) {
    const file = record.place?.file;
    if (!record.launched || !record.testCopy || !record.pid || !file || !isTestCopyFile(file)) return false;
    try {
      const procs = await host.listStudioProcesses();
      const proc = procs.find((p) => p.pid === record.pid && sameFile(p.file, file));
      if (!proc) return false;
      await host.stopStudio(proc.pid, { file });
      Object.assign(record, { closedByGateway: true });
      save();
      log({ type: "open-place", backend: record.machine, message: `${record.key}: closed the test copy's Studio (pid ${proc.pid}): it never connected` });
      return true;
    } catch (e) {
      log({ type: "open-place", backend: record.machine, message: `${record.key}: could not close the test copy's Studio (pid ${record.pid}): ${e.message}` });
      return false;
    }
  }

  // The machine's sign-in state when it is signed out, else null.
  async function signedOutNow(machine, { since = 0, maxAgeMs } = {}) {
    if (!signIn) return null;
    const state = await signIn.check(machine, maxAgeMs === undefined ? {} : { maxAgeMs }).catch(() => null);
    return state?.state === "signed_out" && (!since || !state.at || state.at >= since) ? state : null;
  }

  const signedOutText = (spec, label, record) => `${signedOutMessage(spec.machine)}. Studio on ${label} opened ${describePlace(spec)} on its login dialog, so it could never connect to Studio MCP${record.closedByGateway ? `; the gateway closed that window (pid ${record.pid})` : ""}. Tell the user to open Roblox Studio on ${label} and sign in. Do not open another window there until then: open_test_copy and open_place refuse on '${spec.machine}' while it is signed out.`;

  // A launch that has not connected: signed out, or the generic outcome.
  async function giveUp(record, spec, host, label, outcome, message) {
    const signedOut = record.launched ? await signedOutNow(spec.machine, { since: (record.launchedAt || 0) - 5_000, maxAgeMs: 0 }) : null;
    if (signedOut) {
      record.signedOut = true;
      await closeAbandoned(record, host);
      return settle(record, "failed", signedOutText(spec, label, record), { signedOut: true });
    }
    if (outcome === "open_without_mcp" && await closeAbandoned(record, host)) {
      return settle(record, "failed", `${message}; the gateway closed it (pid ${record.pid}) instead of leaving it open.`);
    }
    return settle(record, outcome, message);
  }

  // ------------------------------------------------------------ watching

  // Follow a starting window until MCP lists it, its process ends, or it has
  // been up long enough that MCP being off is the only explanation.
  function watch(key, spec, host, label, record) {
    const existing = watches.get(key);
    if (existing) return existing;
    const startedAt = record.startedAt || record.launchedAt;
    const promise = (async () => {
      let signInCheckAt = startedAt + settings.signInCheckAfterMs;
      while (!stopped) {
        const listed = await findOpen(spec.machine, spec).catch(() => null);
        if (listed) return settle(record, "connected", null, { targetStudioId: listed.target_studio_id, name: listed.name });
        const procs = await host.listStudioProcesses().catch(() => null);
        if (procs && record.pid && !procs.some((p) => p.pid === record.pid)) {
          const late = await findOpen(spec.machine, spec).catch(() => null);
          if (late) return settle(record, "connected", null, { targetStudioId: late.target_studio_id, name: late.name });
          return giveUp(record, spec, host, label, "failed", `The Studio window for ${describePlace(spec)} on '${spec.machine}' (pid ${record.pid}) closed before its MCP connection came up - it may have crashed, hit a permission prompt, or been closed by the user.`);
        }
        if (Date.now() - startedAt >= settings.connectTimeoutMs) {
          return giveUp(record, spec, host, label, "open_without_mcp", `not listed in MCP ${seconds(Date.now() - startedAt)}s after it started`);
        }
        // Stuck on the login dialog: no reason to wait out connectTimeoutMs.
        if (record.launched && signIn && Date.now() >= signInCheckAt) {
          signInCheckAt = Date.now() + settings.signInCheckEveryMs;
          if (await signedOutNow(spec.machine, { since: (record.launchedAt || 0) - 5_000 })) {
            record.signedOut = true;
            await closeAbandoned(record, host);
            return settle(record, "failed", signedOutText(spec, label, record), { signedOut: true });
          }
        }
        await sleep(settings.pollMs);
      }
      return record;
    })();
    const entry = { record, promise, label };
    watches.set(key, entry);
    promise.finally(() => { if (watches.get(key) === entry) watches.delete(key); wakeAll(); });
    return entry;
  }

  async function withMachineLock(machine, task) {
    const previous = machineLocks.get(machine) || Promise.resolve();
    let release;
    const mine = new Promise((resolve) => { release = resolve; });
    const tail = previous.then(() => mine);
    machineLocks.set(machine, tail);
    await previous;
    try { return await task(); }
    finally { release(); if (machineLocks.get(machine) === tail) machineLocks.delete(machine); }
  }

  // ------------------------------------------------------------ deciding

  // Returns { result } (answer now) or { watch } (wait on it).
  async function decide(key, spec, host, label) {
    const active = watches.get(key);
    if (active) return { watch: active };

    // 1. Already open and connected.
    const listed = await findOpen(spec.machine, spec);
    let record = latest(key);
    if (listed) {
      if (record && !TERMINAL.has(record.outcome)) settle(record, "connected", null, { targetStudioId: listed.target_studio_id, name: listed.name });
      return { result: connected(spec, listed) };
    }

    // 2. Already running, MCP or not: never launch it again.
    const procs = await host.listStudioProcesses();
    // A recorded pid only counts while that process is as old as the launch;
    // a younger one is the OS reusing the number for another window.
    const recorded = (p) => record?.pid && p.pid === record.pid && (p.age === null || p.age * 1000 >= Date.now() - record.launchedAt - 60_000);
    const running = procs.find(recorded) || procs.find((p) => processMatches(p, spec));
    if (running) {
      const ours = record && record.pid === running.pid;
      const startedAt = ours ? (record.startedAt || record.launchedAt) : running.age !== null ? Date.now() - running.age * 1000 : 0;
      if (!ours) record = addRecord({ key, machine: spec.machine, place: placeOf(spec), launched: false, pid: running.pid, launchedAt: Date.now(), startedAt });
      if (Date.now() - startedAt < settings.connectTimeoutMs) {
        // Watched again (e.g. connected, then MCP was turned off): the old
        // outcome no longer holds and must not be handed back as the answer.
        if (TERMINAL.has(record.outcome)) { Object.assign(record, { outcome: "starting", outcomeAt: null, message: null }); save(); }
        return { watch: watch(key, spec, host, label, record) };
      }
      if (record.outcome !== "open_without_mcp") {
        await giveUp(record, spec, host, label, "open_without_mcp", `process ${running.pid} running ${seconds(Date.now() - startedAt)}s but not listed in MCP`);
        if (record.outcome !== "open_without_mcp") return { result: fromRecord(spec, label, record) };
      }
      return { result: withoutMcp(spec, label, running.pid) };
    }

    // A launch left half-finished (the gateway restarted mid-wait) whose
    // window is gone never connected.
    if (record && !TERMINAL.has(record.outcome)) settle(record, "failed", `The Studio window launched for ${describePlace(spec)} on '${spec.machine}'${record.pid ? ` (pid ${record.pid})` : ""} closed before its MCP connection came up.`);

    // 3. Guards. A signed-out Studio would open on its login dialog.
    const signedOut = signIn ? await signIn.problemNow(spec.machine).catch(() => null) : null;
    if (signedOut) {
      return { result: answer("refused", spec, { signed_out: true, message: `${signedOut}. Nothing was launched: Studio there would open on its login dialog and never connect. Tell the user to open Roblox Studio on ${label} and sign in, then try again.` }) };
    }
    const now = Date.now();
    if (record?.launched && (record.outcome === "failed" || record.outcome === "open_without_mcp") && now - record.outcomeAt < settings.relaunchCooldownMs) {
      const wait = seconds(settings.relaunchCooldownMs - (now - record.outcomeAt));
      return { result: answer("refused", spec, { message: `The gateway launched ${describePlace(spec)} on '${spec.machine}' ${seconds(now - record.launchedAt)}s ago and it never connected (${record.outcome}: ${record.message}). It will not launch it again for another ${wait}s. Tell the user rather than retrying.` }) };
    }
    if (spec.file && !(await host.fileExists(spec.file))) {
      return { result: answer("refused", spec, { message: `There is no file at '${spec.file}' on '${spec.machine}'. Check the path with the user.` }) };
    }
    if (spec.placeId && !spec.universeId) {
      if (!universes.has(spec.placeId)) {
        let universeId;
        try { universeId = await findUniverse(spec.placeId); }
        catch (e) { return { result: answer("refused", spec, { message: `Could not look up the universe of place ${spec.placeId} (${e.message}). Pass universe_id as well.` }) }; }
        if (!universeId) return { result: answer("refused", spec, { message: `Roblox has no place ${spec.placeId}. Check the place id.` }) };
        universes.set(spec.placeId, universeId);
      }
      spec.universeId = universes.get(spec.placeId);
    }

    // 4. Launch, spaced from the machine's previous launch (launchGapMs; the
    // machine lock is held, so launches there go one at a time). Recorded
    // before anything runs, so even a launch that dies halfway counts
    // against the cooldown.
    const gap = lastLaunchOn(spec.machine) + settings.launchGapMs - Date.now();
    if (gap > 0) {
      log({ type: "open-place", backend: spec.machine, message: `${key}: waiting ${seconds(gap)}s after the previous launch on '${spec.machine}' (launches that close together sign Studio out)` });
      await sleep(gap);
      if (stopped) return { result: answer("failed", spec, { message: "The gateway is shutting down; nothing was launched. Try again in a minute." }) };
    }
    const before = new Set((await host.listStudioProcesses().catch(() => procs)).map((p) => p.pid));
    record = addRecord({ key, machine: spec.machine, place: placeOf(spec), launched: true, pid: null, launchedAt: Date.now(), outcome: "launching", ...(spec.testCopy ? { testCopy: true } : {}) });
    log({ type: "open-place", backend: spec.machine, message: `${key}: launching` });
    let launched;
    try { launched = await host.launch(spec); }
    catch (e) {
      settle(record, "failed", `Launching Studio on '${spec.machine}' failed: ${e.message}`);
      return { result: fromRecord(spec, label, record) };
    }
    const pid = await identify(host, spec, before, launched?.pid);
    if (!pid) {
      const late = await findOpen(spec.machine, spec).catch(() => null);
      if (late) {
        settle(record, "connected", null, { targetStudioId: late.target_studio_id, name: late.name });
        return { result: connected(spec, late) };
      }
      settle(record, "failed", `Studio was launched on '${spec.machine}' but no new Studio process appeared within ${seconds(settings.identifyTimeoutMs)}s.`);
      return { result: fromRecord(spec, label, record) };
    }
    Object.assign(record, { pid, outcome: "starting" });
    save();
    return { watch: watch(key, spec, host, label, record) };
  }

  // The new Studio process a launch created: the one naming the place if any,
  // otherwise the youngest new one.
  async function identify(host, spec, before, spawnedPid) {
    const deadline = Date.now() + settings.identifyTimeoutMs;
    while (!stopped) {
      const procs = await host.listStudioProcesses().catch(() => []);
      if (spawnedPid && procs.some((p) => p.pid === spawnedPid)) return spawnedPid;
      const fresh = procs.filter((p) => !before.has(p.pid));
      const match = fresh.find((p) => processMatches(p, spec));
      if (match) return match.pid;
      if (fresh.length) return [...fresh].sort((a, b) => (a.age ?? 0) - (b.age ?? 0))[0].pid;
      if (Date.now() >= deadline) return null;
      await sleep(settings.identifyPollMs);
    }
    return null;
  }

  // ------------------------------------------------------------ the tool

  async function toolOpen(args = {}) {
    const spec = parseSpec(args);
    if (spec.error) return reply({ ok: false, status: "refused", message: spec.error });
    if (spec.file && isTestCopyFile(spec.file)) spec.testCopy = true;
    const machine = hostFor(spec.machine);
    if (machine.problem) return reply(answer("refused", spec, { message: machine.problem }));
    const requested = Number(args.wait_seconds);
    const waitMs = Number.isFinite(requested) ? Math.min(Math.max(0, requested * 1000), settings.maxWaitMs) : settings.waitMs;
    const deadline = Date.now() + waitMs;
    const key = keyOf(spec);

    let decision = deciding.get(key);
    if (!decision) {
      decision = withMachineLock(spec.machine, () => decide(key, spec, machine.host, machine.label)).finally(() => deciding.delete(key));
      deciding.set(key, decision);
    }
    let outcome;
    try { outcome = await decision; }
    catch (e) { return reply(answer("failed", spec, { message: `Could not check '${spec.machine}' for ${describePlace(spec)}: ${e.message}. Nothing was launched.` })); }
    if (outcome.result) return reply(outcome.result);

    const { promise, record } = outcome.watch;
    while (!TERMINAL.has(record.outcome) && !draining && !stopped) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      await Promise.race([promise, nap(left)]);
    }
    return reply(fromRecord(spec, machine.label, record));
  }

  const reply = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError: !value.ok });

  function summary() {
    return {
      active: [...watches.values()].map(({ record }) => ({ key: record.key, pid: record.pid, elapsedSeconds: seconds(Date.now() - (record.startedAt || record.launchedAt)) })),
      recent: records.slice(-15).map(({ key, launched, pid, launchedAt, outcome, message, targetStudioId, signedOut, closedByGateway }) => ({
        key, launched, pid, launchedAt: new Date(launchedAt).toISOString(), outcome, ...(message ? { message } : {}), ...(targetStudioId ? { targetStudioId } : {}),
        ...(signedOut ? { signedOut: true } : {}), ...(closedByGateway ? { closedByGateway: true } : {}),
      })),
    };
  }

  const TOOLS = [{
    name: "open_place",
    description: `Open a place in Studio on a machine and wait until it connects; never open Studio any other way. Never opens a place twice. 'connected': use target_studio_id. 'starting': still loading - call again with the same arguments. 'open_without_mcp': open but not connected (MCP off or stuck on a dialog) - stop, ask the user, never call again for that place. 'refused'/'failed': final - tell the user the message. A launch that never connected is not retried for ${seconds(settings.relaunchCooldownMs) / 60} min.`,
    inputSchema: {
      type: "object",
      properties: {
        machine: { type: "string", description: "Machine name from list_roblox_studios." },
        place_id: { type: "integer", minimum: 1, description: "Published place to open. Give this or file." },
        universe_id: { type: "integer", minimum: 1, description: "Universe of place_id; looked up if omitted." },
        file: { type: "string", description: "Absolute .rbxl/.rbxlx path on that machine. Give this or place_id." },
        wait_seconds: { type: "number", description: `Seconds to wait for it to connect, 0-${seconds(settings.maxWaitMs)}. Default ${seconds(settings.waitMs)}.` },
      },
      required: ["machine"],
      additionalProperties: false,
    },
  }];
  const toolNames = new Set(TOOLS.map((tool) => tool.name));

  async function handleTool(name, args) {
    if (name === "open_place") return toolOpen(args);
    throw new Error(`Unknown open_place tool '${name}'.`);
  }

  // Before a restart: waiting calls answer 'starting' now, and the record on
  // disk lets the next process pick the same window up.
  function drain() { draining = true; wakeAll(); }
  function shutdown() { stopped = true; wakeAll(); }

  // The record that became this Studio, newest first: { machine, place, pid,
  // testCopy, launched, launchedAt, connectedAt, undoBaseline }. launched: the gateway
  // started the window (false: it found the window already open and only
  // watched it). undoBaseline: see setUndoBaseline; null if never taken.
  function openedAs(targetStudioId) {
    for (let i = records.length - 1; i >= 0; i--) {
      const r = records[i];
      if (r.targetStudioId === targetStudioId) return { machine: r.machine, place: r.place, pid: r.pid || null, testCopy: Boolean(r.testCopy), launched: Boolean(r.launched), launchedAt: r.launchedAt || null, connectedAt: r.outcome === "connected" ? r.outcomeAt || null : null, undoBaseline: typeof r.undoBaseline === "string" ? r.undoBaseline : null };
    }
    return null;
  }

  // The window's last undo step ("" for none) when nothing in it had been
  // edited yet: right after it connected, and moved along after the
  // gateway's own housekeeping in it. close_studio compares against it.
  function setUndoBaseline(targetStudioId, value) {
    for (let i = records.length - 1; i >= 0; i--) {
      const r = records[i];
      if (r.targetStudioId !== targetStudioId) continue;
      if (r.undoBaseline !== value) { r.undoBaseline = String(value); save(); }
      return true;
    }
    return false;
  }

  // close_studio ended this Studio's window (lib/studio-closer.js). Its
  // record settles "closed": open_place relaunches the place without a
  // cooldown, and the closed window's target_studio_id is never answered as
  // the place being open.
  function markClosed(targetStudioId, message = "closed by close_studio") {
    for (let i = records.length - 1; i >= 0; i--) {
      const r = records[i];
      if (r.targetStudioId !== targetStudioId) continue;
      if (r.outcome !== "closed") settle(r, "closed", message);
      return true;
    }
    return false;
  }

  // A launch of this file on this machine is still being watched (starting
  // up): the stray sweep leaves its window alone.
  function isStarting(machine, file) {
    return [...watches.values()].some(({ record }) => record.machine === machine && sameFile(record.place?.file, file));
  }

  return { TOOLS, toolNames, handleTool, summary, openedAs, markClosed, isClosed, isStarting, setUndoBaseline, drain, shutdown };
}
