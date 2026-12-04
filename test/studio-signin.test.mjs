import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createPlaceLauncher } from "../lib/place-launcher.js";
import { macSignInScan, psSignInScan } from "../lib/place-hosts.js";
import { createSignInWatch, parseSignInScan, signInStateFrom, signedOutMessage } from "../lib/studio-signin.js";
import { createTestCopies } from "../lib/test-copies.js";

const line = (iso, text) => `${iso},1.0,ee7fe180,6,Info [FLog::StudioKeyEvents] ${text}`;
const SUCCESS = "login [end][success]";
const DIALOG = "show login dialog [start]";

// The Mac on 2026-12-03, newest log first, as the scan prints it: a copy that
// signed in at 04:06:50 just before the session ended, copies that opened on
// the login dialog after it, and an old window of the user's own.
const TONIGHT = [
  "LOG 0.749.0_20261203T041306Z_Studio_7e943_last.log",
  "PLACE -localPlaceFile /Users/me/.rag/places/jungle-base-20261203-041302.rbxl",
  line("2026-12-03T04:13:07.867Z", DIALOG),
  "LOG 0.749.0_20261203T040729Z_Studio_624e3_last.log",
  line("2026-12-03T04:07:30.100Z", DIALOG),
  "LOG 0.749.0_20261203T040649Z_Studio_8a683_last.log",
  line("2026-12-03T04:06:50.097Z", SUCCESS),
  "LOG 0.749.0_20261201T231003Z_Studio_a5f60_last.log",
  line("2026-12-01T23:10:05.009Z", DIALOG),
  "GATEWAY_JSON:true",
].join("\n");

test("Studio's login events are read from the scan, newest event deciding", () => {
  const logs = parseSignInScan(TONIGHT);
  assert.equal(logs.length, 4);
  assert.equal(logs[0].place, "/Users/me/.rag/places/jungle-base-20261203-041302.rbxl");
  assert.deepEqual(logs[2].events, [{ at: Date.parse("2026-12-03T04:06:50.097Z"), kind: "success" }]);
  const out = signInStateFrom(logs);
  assert.equal(out.state, "signed_out");
  assert.equal(out.log, "0.749.0_20261203T041306Z_Studio_7e943_last.log");

  // The user signs in at 04:29 (a new window logs success).
  const back = parseSignInScan(`LOG new_Studio_daa90_last.log\n${line("2026-12-03T04:29:53.182Z", SUCCESS)}\n${TONIGHT}`);
  assert.equal(signInStateFrom(back).state, "signed_in");
  // Signing in from the dialog in the same window counts too.
  const same = parseSignInScan(`LOG a_Studio_1_last.log\n${line("2026-12-03T05:00:00.000Z", DIALOG)}\n${line("2026-12-03T05:01:00.000Z", SUCCESS)}`);
  assert.equal(signInStateFrom(same).state, "signed_in");
  assert.equal(signInStateFrom([]).state, "unknown");
  assert.equal(signInStateFrom(parseSignInScan("LOG x_Studio_1_last.log\nnothing here")).state, "unknown");
});

test("a dialog right after another Studio's sign-in is still a sign-out: the race loser logged the account out", () => {
  // The Mac on 2026-12-04: three copies started within 5 s. 128e3 signed in;
  // 754ef's token refresh then failed, and it deleted the saved cookie and
  // logged it out on Roblox before its dialog; 1a58c found no cookie at all.
  // The Mac stayed signed out until the user signed in again.
  const RACE = [
    "LOG 0.749.0_20261204T032546Z_Studio_1a58c_last.log",
    line("2026-12-04T03:25:49.388Z", DIALOG),
    "LOG 0.749.0_20261204T032543Z_Studio_754ef_last.log",
    line("2026-12-04T03:25:44.417Z", DIALOG),
    "LOG 0.749.0_20261204T032541Z_Studio_128e3_last.log",
    line("2026-12-04T03:25:42.388Z", SUCCESS),
    "LOG 0.749.0_20261204T032237Z_Studio_39ed1_last.log",
    line("2026-12-04T03:22:38.785Z", SUCCESS),
  ].join("\n");
  const out = signInStateFrom(parseSignInScan(RACE));
  assert.equal(out.state, "signed_out");
  assert.equal(out.log, "0.749.0_20261204T032546Z_Studio_1a58c_last.log");
  // Signing in again clears it.
  const back = parseSignInScan(`LOG z_Studio_9_last.log\n${line("2026-12-04T03:50:00.000Z", SUCCESS)}\n${RACE}`);
  assert.equal(signInStateFrom(back).state, "signed_in");
});

test("a restart keeps a signed-out machine refused, and checks an unchecked one before the first launch", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-signin-state-"));
  const file = path.join(dir, "sign-in.json");
  try {
    const scans = fakeScans(TONIGHT);
    const hostFor = () => ({ host: scans.host, label: "MacBook" });
    const first = createSignInWatch({ hostFor, file, config: { reuseMs: 0 } });
    assert.equal(await first.problemNow("agent"), "Studio on agent is signed out: sign in", "never checked: problemNow checks before answering");
    assert.equal(scans.count, 1);
    first.shutdown();

    // The gateway restarts. Before any check, the saved state holds.
    scans.output = "GATEWAY_JSON:true"; // and the logs say nothing either way
    const second = createSignInWatch({ hostFor, file, config: { reuseMs: 0 } });
    assert.equal(second.problem("agent"), "Studio on agent is signed out: sign in");
    assert.equal(await second.problemNow("agent"), "Studio on agent is signed out: sign in");
    assert.equal(scans.count, 2, "the loaded state is checked again before a launch");

    // Signed in: saved too, and a restart checks it again before trusting it.
    scans.output = `LOG new_Studio_1_last.log\n${line("2026-12-04T04:00:00.000Z", SUCCESS)}`;
    assert.equal(await second.problemNow("agent"), null);
    second.shutdown();
    const third = createSignInWatch({ hostFor, file, config: { reuseMs: 0 } });
    scans.output = `LOG newer_Studio_2_last.log\n${line("2026-12-04T04:10:00.000Z", DIALOG)}`;
    assert.equal(await third.problemNow("agent"), "Studio on agent is signed out: sign in", "a saved signed_in is not trusted until checked");
    third.shutdown();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the scan scripts look only at Studio logs for the two login events", () => {
  const mac = macSignInScan();
  assert.match(mac, /Library\/Logs\/Roblox/);
  assert.match(mac, /_Studio_\[A-Za-z0-9\]\+_last\\\.log\$/);
  assert.match(mac, /show login dialog \\\[start\\\]\|login \\\[end\\\]\\\[success\\\]/);
  const ps = psSignInScan();
  assert.match(ps, /Roblox\\logs/);
  assert.match(ps, /Select-String/);
});

function fakeScans(initial) {
  const scans = { output: initial, count: 0 };
  scans.host = { async scanSignIn() { scans.count++; return parseSignInScan(scans.output); } };
  return scans;
}

test("the watch flags a signed-out machine, says what to do, and clears once Studio signs in", async () => {
  const scans = fakeScans(TONIGHT);
  const changes = [];
  const watch = createSignInWatch({
    hostFor: (machine) => machine === "agent" ? { host: scans.host, label: "MacBook" } : { problem: "unknown" },
    machines: () => ["agent", "gone"],
    onChange: (change) => changes.push([change.machine, change.state.state]),
    config: { reuseMs: 60_000 },
  });
  assert.equal(watch.problem("agent"), null, "unknown until checked");
  await watch.tick();
  assert.equal(watch.problem("agent"), "Studio on agent is signed out: sign in");
  assert.equal(signedOutMessage("agent"), watch.problem("agent"));
  assert.deepEqual(watch.signedOut().map((m) => [m.machine, m.label]), [["agent", "MacBook"]]);
  assert.match(watch.signedOut()[0].fix, /Open Roblox Studio on MacBook and sign in/);
  assert.equal(watch.summary().agent.state, "signed_out");
  assert.equal(watch.summary().gone, undefined, "a machine with no host is not reported");

  // A recent check is reused.
  await watch.check("agent");
  assert.equal(scans.count, 1);

  scans.output = `LOG new_Studio_daa90_last.log\n${line("2026-12-03T04:29:53.182Z", SUCCESS)}\n${TONIGHT}`;
  assert.equal(await watch.problemNow("agent"), "Studio on agent is signed out: sign in", "problemNow reuses a fresh answer");
  await watch.check("agent", { maxAgeMs: 0 });
  assert.equal(watch.problem("agent"), null);
  assert.deepEqual(watch.signedOut(), []);
  assert.deepEqual(changes, [["agent", "signed_out"], ["agent", "signed_in"]]);

  // No logs at all never clears or sets anything.
  scans.output = "GATEWAY_JSON:true";
  await watch.check("agent", { maxAgeMs: 0 });
  assert.equal(watch.summary().agent.state, "signed_in");
  watch.shutdown();
});

// ------------------------------------------------------------------ launches

const FAST = { waitMs: 2_000, maxWaitMs: 2_000, pollMs: 20, connectTimeoutMs: 600, identifyTimeoutMs: 200, identifyPollMs: 10, signInCheckAfterMs: 50, signInCheckEveryMs: 50, launchGapMs: 0 };
const COPY = "/Users/me/.rag/places/game-20261203-041302.rbxl";

function fakeMac() {
  const world = { procs: [], listed: [], launches: [], stopped: [], nextPid: 2000, scan: "GATEWAY_JSON:true" };
  world.host = {
    async listStudioProcesses() { return world.procs.map((p) => ({ ...p })); },
    async fileExists() { return true; },
    async launch(spec) {
      world.launches.push({ ...spec });
      world.procs.push({ pid: world.nextPid++, age: 0, file: spec.file || null, placeId: spec.placeId || null });
      if (world.onLaunch) world.onLaunch(spec);
      return { pid: null };
    },
    async stopStudio(pid, { file }) { world.stopped.push({ pid, file }); world.procs = world.procs.filter((p) => p.pid !== pid); },
    async scanSignIn() { return parseSignInScan(world.scan); },
  };
  world.studio = {
    async findOpenStudio(machine, spec) {
      const hit = world.listed.find((f) => f === spec.file);
      return hit ? { target_studio_id: "agent:copy", name: "copy" } : null;
    },
  };
  return world;
}

async function launcherFor(t, world, config = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-signin-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const signIn = createSignInWatch({ hostFor: () => ({ host: world.host, label: "MacBook" }), config: { reuseMs: 0 } });
  const launcher = createPlaceLauncher({
    studio: world.studio,
    hostFor: () => ({ host: world.host, label: "MacBook" }),
    dataRoot: dir,
    config: { ...FAST, ...config },
    signIn,
  });
  t.after(() => launcher.shutdown());
  const open = async (args) => JSON.parse((await launcher.handleTool("open_place", args)).content[0].text);
  return { launcher, signIn, open };
}

test("a test copy that opens on the login dialog fails at once as signed out, and its window is closed", async (t) => {
  const world = fakeMac();
  world.onLaunch = () => { world.scan = `LOG c_Studio_1_last.log\n${line(new Date(Date.now() + 10).toISOString(), DIALOG)}`; };
  const { open, launcher } = await launcherFor(t, world);
  const started = Date.now();
  const body = await open({ machine: "agent", file: COPY });
  assert.equal(body.status, "failed");
  assert.equal(body.signed_out, true);
  assert.match(body.message, /^Studio on agent is signed out: sign in\./);
  assert.match(body.message, /the gateway closed that window \(pid 2000\)/);
  assert.match(body.message, /open Roblox Studio on MacBook and sign in/);
  assert.ok(Date.now() - started < FAST.connectTimeoutMs, "it does not wait out the connect timeout");
  assert.deepEqual(world.stopped, [{ pid: 2000, file: COPY }]);
  const recent = launcher.summary().recent.at(-1);
  assert.equal(recent.signedOut, true);
  assert.match(recent.message, /signed out: sign in/);

  // The next copy is refused without launching.
  const next = await open({ machine: "agent", file: COPY.replace("041302", "041400") });
  assert.equal(next.status, "refused");
  assert.equal(next.signed_out, true);
  assert.match(next.message, /^Studio on agent is signed out: sign in\. Nothing was launched/);
  assert.equal(world.launches.length, 1);

  // Signed in again: the next launch goes ahead.
  world.scan = `LOG d_Studio_2_last.log\n${line(new Date(Date.now() + 20).toISOString(), SUCCESS)}`;
  world.onLaunch = (spec) => world.listed.push(spec.file);
  const again = await open({ machine: "agent", file: COPY.replace("041302", "041500") });
  assert.equal(again.status, "connected");
  assert.equal(world.launches.length, 2);
});

test("a test copy that never connects is closed instead of left open; anything else is left alone", async (t) => {
  const world = fakeMac();
  const { open } = await launcherFor(t, world, { signInCheckAfterMs: 10_000 });
  const body = await open({ machine: "agent", file: COPY });
  assert.equal(body.status, "failed");
  assert.equal(body.closed, true);
  assert.match(body.message, /never connected to Studio MCP \(not listed in MCP \d+s after it started; the gateway closed it \(pid 2000\)/);
  assert.deepEqual(world.stopped, [{ pid: 2000, file: COPY }]);

  // A place of the user's (not a test copy) stays open: only the user can fix it.
  const own = await open({ machine: "agent", file: "/Users/me/Games/Mine.rbxl" });
  assert.equal(own.status, "open_without_mcp");
  assert.equal(world.stopped.length, 1);
  assert.equal(world.procs.length, 1);
});

test("launches on one machine are spaced apart, so two Studios never race for the session", async (t) => {
  const world = fakeMac();
  world.scan = `LOG s_Studio_1_last.log\n${line(new Date().toISOString(), SUCCESS)}`;
  const times = [];
  world.onLaunch = (spec) => { times.push(Date.now()); world.listed.push(spec.file); };
  const { open } = await launcherFor(t, world, { launchGapMs: 300 });
  const bodies = await Promise.all([0, 1, 2].map((n) => open({ machine: "agent", file: COPY.replace("041302", `04130${n}`) })));
  assert.deepEqual(bodies.map((b) => b.status), ["connected", "connected", "connected"]);
  assert.equal(times.length, 3);
  for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 290, `launch ${i} came ${times[i] - times[i - 1]} ms after the one before`);
});

// ------------------------------------------------------------------ the sweep

test("the sweep closes orphaned and unresponsive test copies, never active ones, the user's, or on a machine whose list failed", async () => {
  const orphan = "/Users/me/.rag/places/game-20261203-040000.rbxl";
  const young = "/Users/me/.rag/places/game-20261203-040100.rbxl";
  const stuck = "/Users/me/.rag/places/game-20261203-040200.rbxl";
  const playing = "/Users/me/.rag/places/game-20261203-040300.rbxl";
  let procs = [
    { pid: 1, age: 3600, file: orphan },
    { pid: 2, age: 30, file: young },
    { pid: 3, age: 3600, file: stuck },
    { pid: 4, age: 3600, file: playing },
    { pid: 5, age: 90_000, file: null }, // the user's own Studio, on its login page
    { pid: 6, age: 3600, file: "/Users/me/Games/Mine.rbxl" },
  ];
  const stopped = [];
  const launches = {
    "agent:stuck": { machine: "agent", place: { file: stuck }, pid: 3, testCopy: true },
    "agent:playing": { machine: "agent", place: { file: playing }, pid: 4, testCopy: true },
  };
  const copies = createTestCopies({
    dataRoot: os.tmpdir(),
    rojo: { find: () => ({ error: "unused" }) },
    credentials: () => ({}),
    hubMachine: () => "win",
    hostFor: () => ({ host: {
      listStudioProcesses: async () => procs,
      stopStudio: async (pid, { file }) => { stopped.push({ pid, file }); procs = procs.filter((p) => p.pid !== pid); },
    } }),
    launcher: { openedAs: (id) => launches[id] || null, markClosed: () => {}, isStarting: () => false },
  });
  const studios = Object.keys(launches).map((id) => ({ target_studio_id: id }));
  const min = 60_000;
  const t0 = Date.now();
  const since = new Date(t0 - 6 * min).toISOString();
  const unresponsive = [
    { targetStudioId: "agent:stuck", quarantined: true, since },
    { targetStudioId: "agent:playing", quarantined: true, since },
  ];
  const isActive = (id) => id === "agent:playing";

  // A failed list never reaps strays.
  await copies.closeIdle(studios, { machines: ["agent"], listedMachines: new Set(), now: t0 });
  await copies.closeIdle(studios, { machines: ["agent"], listedMachines: new Set(), now: t0 + 3 * min });
  assert.deepEqual(stopped, []);

  const listedMachines = new Set(["agent"]);
  const first = await copies.closeIdle(studios, { machines: ["agent"], listedMachines, unresponsive, isActive, now: t0 });
  assert.deepEqual(first.map((c) => c.target_studio_id), ["agent:stuck"], "the unresponsive copy goes at once; the one playtesting stays");
  await copies.closeIdle(studios, { machines: ["agent"], listedMachines, isActive, now: t0 + 3 * min });
  assert.deepEqual(stopped.map((s) => s.pid), [3, 1], "the orphan goes on its second sighting; the young one and the user's windows stay");
  assert.ok(procs.some((p) => p.pid === 2) && procs.some((p) => p.pid === 5) && procs.some((p) => p.pid === 6));
});
