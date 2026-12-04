import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createPlaceLauncher } from "../lib/place-launcher.js";
import { backendOs, macLaunchScript, macStudioBinary,parseElapsed, parseMacProcesses, parseWindowsProcesses, placeFromCommandLine, protocolLaunch, shQuote } from "../lib/place-hosts.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const FAST = { waitMs: 2_000, maxWaitMs: 2_000, pollMs: 20, connectTimeoutMs: 400, identifyTimeoutMs: 200, identifyPollMs: 10, launchGapMs: 0 };

// One fake machine 'win': Studio processes the host reports, windows the MCP
// list shows, and what a launch does.
function fakeWorld() {
  const world = {
    procs: [],
    listed: [],
    launches: [],
    nextPid: 1000,
    files: new Set(["C:\\Games\\Test.rbxl"]),
    // What a launch does; default: a new process naming the place appears.
    onLaunch: (spec) => world.spawn(spec),
    spawn(spec) {
      const pid = world.nextPid++;
      world.procs.push({ pid, age: 0, title: null, placeId: spec.placeId || null, universeId: spec.universeId || null, file: spec.file || null });
      return pid;
    },
    list(spec, name) { world.listed.push({ spec, target_studio_id: `win:studio-${world.listed.length + 1}`, name }); },
  };
  const matches = (entry, spec) => spec.file ? entry.spec.file?.toLowerCase() === spec.file.toLowerCase() : entry.spec.placeId === spec.placeId;
  world.host = {
    async listStudioProcesses() { return world.procs.map((p) => ({ ...p })); },
    async fileExists(file) { return world.files.has(file); },
    async launch(spec) { world.launches.push({ ...spec }); world.onLaunch(spec); return { pid: null }; },
  };
  world.studio = {
    async findOpenStudio(machine, spec, { skip = () => false } = {}) {
      const hit = world.listed.find((entry) => matches(entry, spec) && !skip(entry.target_studio_id));
      return hit ? { target_studio_id: hit.target_studio_id, name: hit.name } : null;
    },
  };
  return world;
}

async function setup(t, config = {}, world = fakeWorld(), dataRoot = null, extra = {}) {
  const dir = dataRoot || await mkdtemp(path.join(os.tmpdir(), "studio-gateway-open-place-"));
  if (!dataRoot) t.after(() => rm(dir, { recursive: true, force: true }));
  const launcher = createPlaceLauncher({
    studio: world.studio,
    hostFor: (machine) => machine === "win" ? { host: world.host, label: "Test PC" } : { problem: `Machine '${machine}' is not enabled in the gateway.` },
    dataRoot: dir,
    config: { ...FAST, ...config },
    findUniverse: async (placeId) => placeId === 404 ? null : 7,
    ...extra,
  });
  t.after(() => launcher.shutdown());
  const open = async (args) => {
    const result = await launcher.handleTool("open_place", args);
    const body = JSON.parse(result.content[0].text);
    assert.equal(result.isError, !body.ok);
    return body;
  };
  return { world, launcher, open, dir };
}

test("a place already listed in MCP is answered as connected and never launched", async (t) => {
  const { world, open } = await setup(t);
  world.procs.push({ pid: 5, age: 999, placeId: 42 });
  world.list({ placeId: 42 }, "Game (placeId: 42)");
  const body = await open({ machine: "win", place_id: 42 });
  assert.equal(body.status, "connected");
  assert.equal(body.target_studio_id, "win:studio-1");
  assert.equal(world.launches.length, 0);
});

test("a place running without MCP is open_without_mcp, terminally, and never launched again", async (t) => {
  const { world, open } = await setup(t);
  world.procs.push({ pid: 5, age: 3600, placeId: 42 });
  for (let i = 0; i < 3; i++) {
    const body = await open({ machine: "win", place_id: 42 });
    assert.equal(body.status, "open_without_mcp");
    assert.equal(body.pid, 5);
    assert.match(body.message, /only the user/i);
  }
  assert.equal(world.launches.length, 0);
});

test("a file window is recognised by its Windows title even when its command line is bare", async (t) => {
  const { world, open } = await setup(t);
  world.procs.push({ pid: 9, age: 3600, title: "C:\\Games\\TEST.rbxl - Roblox Studio" });
  assert.equal((await open({ machine: "win", file: "C:\\Games\\Test.rbxl" })).status, "open_without_mcp");
  assert.equal(world.launches.length, 0);
});


test("concurrent calls for one place share a single launch", async (t) => {
  const { world, open } = await setup(t);
  world.onLaunch = (spec) => { world.spawn(spec); setTimeout(() => world.list(spec, "Game (placeId: 42)"), 100); };
  const bodies = await Promise.all(Array.from({ length: 5 }, () => open({ machine: "win", place_id: 42 })));
  assert.equal(world.launches.length, 1);
  for (const body of bodies) assert.equal(body.status, "connected");
  assert.equal(world.launches[0].universeId, 7, "the universe is looked up when omitted");
});

test("a call that runs out of wait answers starting, and the next call keeps waiting without relaunching", async (t) => {
  const { world, open } = await setup(t, { connectTimeoutMs: 5_000 });
  const first = await open({ machine: "win", place_id: 42, wait_seconds: 0 });
  assert.equal(first.status, "starting");
  assert.match(first.message, /call open_place again/i);
  assert.equal((await open({ machine: "win", place_id: 42, wait_seconds: 0.05 })).status, "starting");
  world.list({ placeId: 42 }, "Game (placeId: 42)");
  assert.equal((await open({ machine: "win", place_id: 42 })).status, "connected");
  assert.equal(world.launches.length, 1);
});

test("a launched window that never shows up in MCP becomes open_without_mcp and is never relaunched", async (t) => {
  const { world, open } = await setup(t);
  assert.equal((await open({ machine: "win", place_id: 42 })).status, "open_without_mcp");
  for (let i = 0; i < 3; i++) assert.equal((await open({ machine: "win", place_id: 42 })).status, "open_without_mcp");
  assert.equal(world.launches.length, 1);
});

test("a window recognised only by the gateway's recorded pid is never relaunched", async (t) => {
  const { world, open } = await setup(t);
  // Like a Mac window whose command line does not name the place.
  world.onLaunch = () => { world.procs.push({ pid: world.nextPid++, age: 0 }); };
  assert.equal((await open({ machine: "win", place_id: 42 })).status, "open_without_mcp");
  assert.equal((await open({ machine: "win", place_id: 42 })).status, "open_without_mcp");
  assert.equal(world.launches.length, 1);
});

test("a window that closes before connecting fails, then the place is in cooldown", async (t) => {
  const { world, open } = await setup(t);
  world.onLaunch = (spec) => { const pid = world.spawn(spec); setTimeout(() => { world.procs = world.procs.filter((p) => p.pid !== pid); }, 80); };
  const failed = await open({ machine: "win", place_id: 42 });
  assert.equal(failed.status, "failed");
  assert.match(failed.message, /closed before/);
  const refused = await open({ machine: "win", place_id: 42 });
  assert.equal(refused.status, "refused");
  assert.match(refused.message, /will not launch it again/);
  assert.equal(world.launches.length, 1);
});

test("a launch that produces no Studio process fails and counts toward the cooldown", async (t) => {
  const { world, open } = await setup(t);
  world.onLaunch = () => {};
  assert.equal((await open({ machine: "win", place_id: 42 })).status, "failed");
  assert.equal((await open({ machine: "win", place_id: 42 })).status, "refused");
  assert.equal(world.launches.length, 1);
});

test("a launch command that errors fails and counts toward the cooldown", async (t) => {
  const { world, open } = await setup(t);
  world.onLaunch = () => { throw new Error("Nobody is logged in"); };
  const body = await open({ machine: "win", place_id: 42 });
  assert.equal(body.status, "failed");
  assert.match(body.message, /Nobody is logged in/);
  assert.equal((await open({ machine: "win", place_id: 42 })).status, "refused");
});

test("a window that connected and then dropped out of MCP is not reported as connected", async (t) => {
  const { world, open } = await setup(t, { connectTimeoutMs: 600 });
  world.onLaunch = (spec) => { world.spawn(spec); world.list(spec, "Game (placeId: 42)"); };
  assert.equal((await open({ machine: "win", place_id: 42 })).status, "connected");
  world.listed = []; // MCP turned off in that window, well inside the connect window
  const early = await open({ machine: "win", place_id: 42, wait_seconds: 0 });
  assert.equal(early.status, "starting", "the stale 'connected' must not be handed back");
  assert.equal((await open({ machine: "win", place_id: 42 })).status, "open_without_mcp");
  assert.equal(world.launches.length, 1);
});

test("a place that connected and was then closed by the user can be reopened", async (t) => {
  const { world, open } = await setup(t);
  world.onLaunch = (spec) => { world.spawn(spec); world.list(spec, "Game (placeId: 42)"); };
  assert.equal((await open({ machine: "win", place_id: 42 })).status, "connected");
  world.procs = []; world.listed = [];
  assert.equal((await open({ machine: "win", place_id: 42 })).status, "connected");
  assert.equal(world.launches.length, 2);
});

// close_studio ends a window and marks its launch closed. The machine's MCP
// proxy may list the dead window a little longer; open_place must neither
// answer with it nor hold the place in cooldown.
test("a place close_studio closed reopens at once, never answering with the closed window", async (t) => {
  const { world, open, launcher, dir } = await setup(t);
  world.onLaunch = (spec) => { world.spawn(spec); world.list(spec, "Game (placeId: 42)"); };
  const first = await open({ machine: "win", place_id: 42 });
  assert.equal(first.status, "connected");
  assert.equal(launcher.openedAs(first.target_studio_id).launched, true);

  world.procs = []; // the process is gone, but the proxy still lists win:studio-1
  assert.equal(launcher.markClosed(first.target_studio_id), true);
  assert.equal(launcher.isClosed(first.target_studio_id), true);
  assert.equal(launcher.markClosed("win:nope"), false);
  assert.equal(launcher.summary().recent.at(-1).outcome, "closed");

  const again = await open({ machine: "win", place_id: 42 });
  assert.equal(again.status, "connected");
  assert.notEqual(again.target_studio_id, first.target_studio_id, "the closed window is never handed back");
  assert.equal(world.launches.length, 2, "reopened right away, no cooldown");

  // The closed mark is on disk: a restarted gateway skips that window too.
  launcher.shutdown();
  const restarted = await setup(t, {}, world, dir);
  assert.equal(restarted.launcher.isClosed(first.target_studio_id), true);
  assert.equal((await restarted.open({ machine: "win", place_id: 42 })).target_studio_id, again.target_studio_id);
});

// close_studio's undo baseline is taken when a window the gateway launched
// first connects; test copies and windows it only found open get none.
test("a launched window's first connect asks for its undo baseline, which is kept on disk", async (t) => {
  const connected = [];
  const { world, open, launcher, dir } = await setup(t, {}, fakeWorld(), null, { onConnected: (id) => connected.push(id) });
  world.onLaunch = (spec) => { world.spawn(spec); world.list(spec, spec.file ? "x.rbxl" : "Game (placeId: 42)"); };
  const first = await open({ machine: "win", place_id: 42 });
  assert.deepEqual(connected, [first.target_studio_id]);
  assert.equal(launcher.openedAs(first.target_studio_id).undoBaseline, null);
  assert.equal(launcher.setUndoBaseline(first.target_studio_id, "Assistant 1"), true);
  assert.equal(launcher.setUndoBaseline("win:nope", "x"), false);
  await open({ machine: "win", place_id: 42 });
  assert.equal(connected.length, 1, "asked once, not on every open_place answer");

  // A test copy, and a window the user opened: no baseline.
  const copy = String.raw`C:\Users\me\AppData\Local\RAG\places\game-20261102-120000.rbxl`;
  world.files.add(copy);
  assert.equal((await open({ machine: "win", file: copy })).status, "connected");
  world.procs.push({ pid: 77, age: 0, placeId: 99 });
  world.list({ placeId: 99 }, "Mine (placeId: 99)");
  assert.equal((await open({ machine: "win", place_id: 99 })).status, "connected");
  assert.equal(connected.length, 1);

  launcher.shutdown();
  const restarted = await setup(t, {}, world, dir);
  assert.equal(restarted.launcher.openedAs(first.target_studio_id).undoBaseline, "Assistant 1");
});

// No rate caps: a place that connected and was closed reopens as often as
// asked, and a machine takes as many windows as agents open on it.
test("launches are not capped per place or per machine", async (t) => {
  const { world, open } = await setup(t);
  world.onLaunch = (spec) => { world.spawn(spec); world.list(spec, "x"); };
  const cycle = async (args) => { const body = await open(args); world.procs = []; world.listed = []; return body; };
  for (let i = 0; i < 5; i++) assert.equal((await cycle({ machine: "win", place_id: 1 })).status, "connected");
  for (let place = 2; place <= 8; place++) assert.equal((await cycle({ machine: "win", place_id: place })).status, "connected");
  assert.equal(world.launches.length, 12);
});

test("test copies and places open side by side and are told apart", async (t) => {
  const { world, open, launcher } = await setup(t);
  world.onLaunch = (spec) => { world.spawn(spec); world.list(spec, "x"); };
  const copies = ["a", "b", "c", "d"].map((n) => `C:\\Users\\me\\AppData\\Local\\RAG\\places\\game-2026102${n === "a" ? 1 : 2}-12000${"abcd".indexOf(n)}.rbxl`);
  for (const file of copies) world.files.add(file);
  for (const file of copies) assert.equal((await open({ machine: "win", file })).status, "connected");
  assert.equal((await open({ machine: "win", place_id: 1 })).status, "connected");
  assert.equal((await open({ machine: "win", place_id: 2 })).status, "connected");
  assert.equal((await open({ machine: "win", place_id: 3 })).status, "connected");
  const opened = launcher.openedAs("win:studio-1");
  assert.deepEqual({ ...opened, launchedAt: typeof opened.launchedAt, connectedAt: typeof opened.connectedAt }, { machine: "win", place: { file: copies[0] }, pid: 1000, testCopy: true, launched: true, launchedAt: "number", connectedAt: "number", undoBaseline: null });
  assert.equal(launcher.openedAs("win:studio-5").testCopy, false);
  assert.equal(launcher.openedAs("win:nope"), null);
});

test("a Studio the user just opened is waited for, not launched again", async (t) => {
  const { world, open } = await setup(t);
  world.procs.push({ pid: 77, age: 0, placeId: 42 });
  setTimeout(() => world.list({ placeId: 42 }, "Game (placeId: 42)"), 100);
  assert.equal((await open({ machine: "win", place_id: 42 })).status, "connected");
  assert.equal(world.launches.length, 0);
});

test("launch records survive a gateway restart", async (t) => {
  const world = fakeWorld();
  const first = await setup(t, { connectTimeoutMs: 5_000 }, world);
  world.onLaunch = () => { world.procs.push({ pid: 4242, age: 0 }); };
  assert.equal((await first.open({ machine: "win", place_id: 42, wait_seconds: 0 })).status, "starting");
  first.launcher.shutdown();
  const second = await setup(t, { connectTimeoutMs: 5_000 }, world, first.dir);
  assert.equal((await second.open({ machine: "win", place_id: 42, wait_seconds: 0 })).status, "starting");
  assert.equal(world.launches.length, 1, "the window recorded by the old process is not launched again");
  world.list({ placeId: 42 }, "Game (placeId: 42)");
  assert.equal((await second.open({ machine: "win", place_id: 42 })).status, "connected");
  assert.equal(world.launches.length, 1);
});

test("a recorded pid reused by the OS for a younger window does not count", async (t) => {
  const world = fakeWorld();
  const first = await setup(t, { relaunchCooldownMs: 0 }, world);
  world.onLaunch = (spec) => { world.spawn(spec); world.list(spec, "x"); };
  assert.equal((await first.open({ machine: "win", place_id: 42 })).status, "connected");
  const pid = world.procs[0].pid;
  world.listed = [];
  // An hour later the same pid is some other place's brand-new window.
  world.procs = [{ pid, age: 0, placeId: 99 }];
  const realNow = Date.now;
  Date.now = () => realNow() + 60 * 60_000;
  try { assert.equal((await first.open({ machine: "win", place_id: 42 })).status, "connected"); }
  finally { Date.now = realNow; }
  assert.equal(world.launches.length, 2);
});

test("bad input, missing files, unknown places and unknown machines are refused without launching", async (t) => {
  const { world, open } = await setup(t);
  const refusals = [
    [{ machine: "win" }, /exactly one of/],
    [{ machine: "win", place_id: 1, file: "C:\\Games\\Test.rbxl" }, /exactly one of/],
    [{ machine: "win", place_id: -4 }, /positive integer/],
    [{ machine: "win", file: "Test.rbxl" }, /absolute path/],
    [{ machine: "win", file: "C:\\Games\\Test.txt" }, /\.rbxl/],
    [{ machine: "win", file: "C:\\Games\\Missing.rbxl" }, /no file/],
    [{ machine: "win", place_id: 404 }, /no place 404/],
    [{ machine: "mars", place_id: 1 }, /not enabled/],
    [{ place_id: 1 }, /needs machine/],
  ];
  for (const [args, pattern] of refusals) {
    const body = await open(args);
    assert.equal(body.status, "refused", JSON.stringify(args));
    assert.match(body.message, pattern);
  }
  assert.equal(world.launches.length, 0);
});

// ------------------------------------------------------------------ hosts

test("Windows process listings are parsed from real Studio command lines", () => {
  const rows = [
    { pid: 17308, session: 1, age: 120, title: "My Obby - Roblox Studio", commandLine: "\"C:\\Users\\me\\AppData\\Local\\Roblox\\Versions\\version-76e1a02649ad4f35\\RobloxStudioBeta.exe\" -task EditPlace -universeId 33333333333 -placeId 111111111111111 -userid 1000000001 -parentPid 11876 -channel production" },
    { pid: 52928, session: 1, age: 5, title: "", commandLine: "\"C:\\...\\RobloxStudioBeta.exe\" roblox-studio:1+launchmode:edit+launchtime:1791405577818+task:EditPlace+placeId:22222222222222+universeId:33333333333+avatar+channel:" },
    { pid: 58192, session: 1, age: 9, title: "C:\\Users\\me\\Documents\\My Games\\Old Game.rbxl - Old Game - Roblox Studio", commandLine: "\"C:\\...\\RobloxStudioBeta.exe\" \"C:\\Users\\me\\Documents\\My Games\\Old Game.rbxl\"" },
    { pid: 60000, session: 1, age: 1, title: null, commandLine: null },
    // The gateway's own local launch: neither the exe nor the file is quoted.
    { pid: 39340, session: 1, age: 3, title: null, commandLine: "C:\\Users\\me\\AppData\\Local\\Roblox\\Versions\\v\\RobloxStudioBeta.exe C:\\Users\\me\\AppData\\Local\\Temp\\close-test.rbxlx" },
  ];
  const parsed = parseWindowsProcesses(`noise\r\nGATEWAY_JSON:${JSON.stringify(rows)}\r\n`);
  assert.deepEqual(parsed.map((p) => [p.pid, p.placeId, p.universeId, p.file]), [
    [17308, 111111111111111, 33333333333, null],
    [52928, 22222222222222, 33333333333, null],
    [58192, null, null, "C:\\Users\\me\\Documents\\My Games\\Old Game.rbxl"],
    [60000, null, null, null],
    [39340, null, null, "C:\\Users\\me\\AppData\\Local\\Temp\\close-test.rbxlx"],
  ]);
  // PowerShell 5.1 collapses a one-element array to an object.
  assert.equal(parseWindowsProcesses(`GATEWAY_JSON:${JSON.stringify(rows[0])}`).length, 1);
  assert.deepEqual(parseWindowsProcesses("GATEWAY_JSON:[]"), []);
  assert.throws(() => parseWindowsProcesses("Access denied"), /no result/);
});

test("Mac ps output keeps only Studio windows, including ones that do not name their place", () => {
  const ps = [
    "32599       01:02:03 /Applications/RobloxStudio.app/Contents/MacOS/StudioMCP",
    "57614  3-04:12:01 /Applications/RobloxStudio.app/Contents/MacOS/RobloxCrashHandler --no-rate-limit --studioPid 57610",
    "87086  2-01:00:00 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -protocolString roblox-studio:1+launchmode:edit+task:EditPlace+placeId:22222222222222+universeId:33333333333+avatar -protocolHandlerLaunch",
    "88520       12:34 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -userid 1000000002 -parentPid 57610 -channel production",
    "99999       00:05 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -task EditFile -localPlaceFile /Users/me/My Game.rbxl",
  ].join("\n");
  assert.deepEqual(parseMacProcesses(ps).map((p) => [p.pid, p.age, p.placeId, p.file]), [
    [87086, 2 * 86400 + 3600, 22222222222222, null],
    [88520, 754, null, null],
    [99999, 5, null, "/Users/me/My Game.rbxl"],
  ]);
});

test("host helpers: elapsed times, command lines, OS detection, quoting", () => {
  assert.equal(parseElapsed("05"), null);
  assert.equal(parseElapsed("00:05"), 5);
  assert.equal(parseElapsed("1:00:05"), 3605);
  assert.equal(parseElapsed("2-00:00:00"), 172800);
  assert.deepEqual(placeFromCommandLine("x -placeId 5"), { placeId: 5, universeId: null, file: null });
  // The Mac protocol handler's form for a file, and the direct EditFile form.
  assert.equal(placeFromCommandLine("-protocolString file:///Users/me/My%20Game.rbxlx -protocolHandlerLaunch").file, "/Users/me/My Game.rbxlx");
  assert.equal(placeFromCommandLine("-task EditFile -localPlaceFile /Users/me/My Game.rbxlx").file, "/Users/me/My Game.rbxlx");
  assert.equal(macStudioBinary({ args: ["host", "/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP"] }, true), "/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio");
  assert.equal(macStudioBinary({ args: ["host", "~/bin/StudioMCP"] }, true), "/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio");
  assert.equal(protocolLaunch({ placeId: 5, universeId: 6 }), "roblox-studio:1+launchmode:edit+task:EditPlace+placeId:5+universeId:6");
  // A Mac opens Studio behind whatever its user is doing, as a new instance.
  const fileLaunch = macLaunchScript("/Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio", { file: "/Users/me/.rag/places/g-20261108-010203.rbxl" });
  assert.match(fileLaunch, /open -g -n -a '\/Applications\/RobloxStudio\.app' --args -task EditFile -localPlaceFile '\/Users\/me\/\.rag\/places\/g-20261108-010203\.rbxl'/);
  assert.doesNotMatch(fileLaunch, /nohup/);
  assert.equal(macLaunchScript("/x/RobloxStudio", { placeId: 5 }), "open -g 'roblox-studio:1+launchmode:edit+task:EditPlace+placeId:5'");
  assert.equal(backendOs({ args: ["host", "/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP"] }, true), "mac");
  assert.equal(backendOs({ args: ["host", "cd /d %LOCALAPPDATA%\\Roblox && mcp.bat"] }, true), "windows");
  assert.equal(backendOs({ args: ["host", "something"] }, true), null);
  assert.equal(backendOs({ os: "mac", args: [] }, true), "mac");
  assert.equal(shQuote("/Users/me/it's.rbxl"), "'/Users/me/it'\\''s.rbxl'");
});
