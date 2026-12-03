import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createTestCopies, deliveryLocation, findLune, mergeTree, parseProjectJson, testCopyLimit } from "../lib/test-copies.js";
import { isTestCopyFile } from "../lib/place-hosts.js";

const has = (command) => { try { execFileSync(command, ["--version"], { stdio: "ignore" }); return true; } catch { return false; } };
const LUNE = findLune();
const tools = has("rojo") && has(LUNE);

test("project files with comments and trailing commas still parse", () => {
  const project = parseProjectJson(`{
    // the game
    "name": "Game // not a comment",
    /* block */ "servePlaceIds": [123,],
    "tree": { "$className": "DataModel", },
  }`);
  assert.equal(project.name, "Game // not a comment");
  assert.deepEqual(project.servePlaceIds, [123]);
});

test("the merge tree keeps what Rojo's sync rules need", () => {
  const tree = mergeTree({
    $className: "DataModel",
    ServerScriptService: { $className: "ServerScriptService", $ignoreUnknownInstances: true, $path: "src/server" },
    Lighting: { $className: "Lighting", $properties: { Brightness: 2 } },
    ReplicatedStorage: { $className: "ReplicatedStorage", Packages: { $path: "Packages" }, Tagged: { $className: "Folder", $attributes: { a: 1 } } },
  });
  assert.equal(tree.path, false);
  assert.deepEqual(tree.children.ServerScriptService, { path: true, properties: [], children: {}, ignoreUnknown: true });
  assert.deepEqual(tree.children.Lighting.properties, ["Brightness"]);
  assert.equal(tree.children.ReplicatedStorage.children.Packages.path, true);
  assert.equal(tree.children.ReplicatedStorage.children.Packages.ignoreUnknown, undefined);
  assert.deepEqual(tree.children.ReplicatedStorage.children.Tagged.properties, ["Attributes"]);
});

test("both asset delivery answers give the file's location", () => {
  assert.equal(deliveryLocation({ location: "https://a" }), "https://a");
  assert.equal(deliveryLocation({ locations: [{ assetFormat: "source", location: "https://b" }] }), "https://b");
  assert.equal(deliveryLocation({ errors: [] }), null);
});

const write = (root, file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

// What a merged place holds: every instance path with scripts' Source.
function dump(place) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rag-dump-"));
  const script = path.join(dir, "dump.luau");
  fs.writeFileSync(script, `
local fs = require("@lune/fs")
local process = require("@lune/process")
local roblox = require("@lune/roblox")
local serde = require("@lune/serde")
local game = roblox.deserializePlace(fs.readFile(process.args[1]))
local out = {}
for _, service in { "Workspace", "ServerScriptService", "ReplicatedStorage" } do
  for _, d in game:GetService(service):GetDescendants() do
    out[d:GetFullName()] = if d:IsA("LuaSourceContainer") then d.Source else d.ClassName
  end
end
print(serde.encode("json", out))`);
  try { return JSON.parse(execFileSync(LUNE, ["run", script, place], { encoding: "utf8" }).trim().split(/\r?\n/).at(-1)); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// The whole tool on real Rojo and Lune: a download (faked fetch), the build,
// the merge, a delivery to another machine and the open.
test("open_test_copy lays the project over the downloaded place and opens it on the machine", { skip: !tools && "needs rojo and lune on PATH" }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rag-copy-"));
  try {
    // The live place: a map, an old script, a loose server script the
    // project does not know, and a shared module the repo has changed.
    const live = path.join(root, "live");
    write(live, "live.project.json", JSON.stringify({ name: "live", tree: {
      $className: "DataModel",
      Workspace: { $className: "Workspace", Map: { $className: "Model", Floor: { $className: "Part" } } },
      ServerScriptService: { $className: "ServerScriptService", Main: { $path: "Main.server.luau" }, Studio: { $path: "Studio.server.luau" } },
      ReplicatedStorage: { $className: "ReplicatedStorage", Shared: { $path: "shared" }, Assets: { $className: "Folder", Sword: { $className: "Tool" } } },
    } }));
    write(live, "Main.server.luau", "print('old main')");
    write(live, "Studio.server.luau", "print('made in studio')");
    write(live, "shared/Config.luau", "return 'old'");
    write(live, "shared/Stale.luau", "return 'deleted from the repo'");
    const snapshot = path.join(root, "snapshot.rbxl");
    execFileSync("rojo", ["build", path.join(live, "live.project.json"), "--output", snapshot]);

    // The repo: partially managed, like the user's games.
    const repo = path.join(root, "repo");
    write(repo, "game.project.json", `{
      // servePlaceIds names the place to snapshot
      "name": "Game", "servePlaceIds": [4242],
      "tree": { "$className": "DataModel",
        "ServerScriptService": { "$className": "ServerScriptService", "$ignoreUnknownInstances": true, "$path": "src/server" },
        "ReplicatedStorage": { "$className": "ReplicatedStorage", "Shared": { "$className": "Folder", "$path": "src/shared" } } } }`);
    write(repo, "src/server/Main.server.luau", "print('new main')");
    write(repo, "src/shared/Config.luau", "return 'new'");

    const requests = [];
    const fetchImpl = async (url, { headers }) => {
      requests.push({ url, key: headers["x-api-key"] || null });
      if (url.includes("asset-delivery-api")) return new Response(JSON.stringify({ location: "https://cdn.example/place" }), { status: 200 });
      return new Response(fs.readFileSync(snapshot), { status: 200 });
    };
    const delivered = [];
    const opened = [];
    const copies = createTestCopies({
      dataRoot: path.join(root, "data"),
      rojo: { find: () => ({ project: { id: "game-1", name: "Game", projectPath: path.join(repo, "game.project.json") } }) },
      rojoCommand: "rojo",
      luneCommand: LUNE,
      credentials: () => ({ apiKey: "key", cookie: "" }),
      hubMachine: () => "win",
      hostFor: () => ({ host: {
        listStudioProcesses: async () => [],
        writePlace: async (name, bytes) => { delivered.push({ name, bytes: bytes.length }); return { path: `/Users/agent/.rag/places/${name}` }; },
      } }),
      launcher: { handleTool: async (name, args) => { opened.push(args); return { structuredContent: { ok: true, status: "connected", target_studio_id: "agent:abc" }, isError: false }; } },
      fetchImpl,
    });

    const result = (await copies.handleTool("open_test_copy", { project: "Game", machine: "agent" })).structuredContent;
    assert.equal(result.ok, true, result.error);
    assert.deepEqual(requests.map((r) => r.url), ["https://apis.roblox.com/asset-delivery-api/v1/assetId/4242", "https://cdn.example/place"]);
    assert.equal(requests[0].key, "key");
    assert.equal(result.snapshot.place_id, 4242);
    assert.equal(delivered.length, 1);
    assert.equal(result.file, `/Users/agent/.rag/places/${delivered[0].name}`);
    assert.deepEqual(opened, [{ machine: "agent", file: result.file }]);
    assert.equal(result.opened.target_studio_id, "agent:abc");

    const copyFile = path.join(root, "data", "places", "copies", delivered[0].name);
    const place = dump(copyFile);
    assert.equal(place["Workspace.Map.Floor"], "Part", "the map stays");
    assert.equal(place["ReplicatedStorage.Assets.Sword"], "Tool", "assets outside the project stay");
    assert.equal(place["ServerScriptService.Main"], "print('new main')", "the repo's code replaces the place's");
    assert.equal(place["ServerScriptService.Studio"], "print('made in studio')", "$ignoreUnknownInstances keeps the place's own scripts");
    assert.equal(place["ReplicatedStorage.Shared.Config"], "return 'new'");
    assert.equal(place["ReplicatedStorage.Shared.Stale"], undefined, "a $path folder drops what the repo no longer has");

    // A second copy within a minute reuses the download.
    const again = (await copies.handleTool("open_test_copy", { project: "Game", machine: "win", open: false })).structuredContent;
    assert.equal(again.ok, true, again.error);
    assert.equal(again.snapshot.downloaded, false);
    assert.equal(requests.length, 2);
    assert.match(again.file, /copies[\\/]game(-\d+)?-\d{8}-\d{6}\.rbxl$/, "the hub opens its own copy");

    // Copies opened in the same second never share a file.
    const pair = await Promise.all([1, 2].map(() => copies.handleTool("open_test_copy", { project: "Game", machine: "agent" })));
    const files = pair.map((r) => r.structuredContent.file);
    assert.notEqual(files[0], files[1]);
    for (const file of files) assert.ok(isTestCopyFile(file), file);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  }
});

test("a place nobody can download says how to allow it", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rag-copy-"));
  try {
    write(root, "game.project.json", JSON.stringify({ name: "Game", servePlaceIds: [7], tree: { $className: "DataModel" } }));
    const copies = createTestCopies({
      dataRoot: path.join(root, "data"),
      rojo: { find: () => ({ project: { id: "g", name: "Game", projectPath: path.join(root, "game.project.json") } }) },
      rojoCommand: "rojo",
      luneCommand: "lune",
      credentials: () => ({ apiKey: "key", cookie: "" }),
      hubMachine: () => "win",
      hostFor: () => ({ host: { listStudioProcesses: async () => [] } }),
      launcher: { handleTool: async () => assert.fail("nothing to open") },
      fetchImpl: async () => new Response(JSON.stringify({ errors: [{ code: 0, message: "Scope not authorized." }] }), { status: 403 }),
    });
    const result = (await copies.handleTool("open_test_copy", { project: "Game" })).structuredContent;
    assert.equal(result.ok, false);
    assert.equal(result.stage, "build");
    assert.match(result.error, /Scope not authorized/);
    assert.match(result.error, /legacy-asset:manage/);
    assert.match(result.error, /place_file/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  }
});

// With a playtest machine set, copies go there and never to the hub: not
// when it is full, not when it is down, not when the hub is asked for.
test("open_test_copy uses the playtest machine and never the hub", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rag-copy-"));
  try {
    write(root, "game.project.json", JSON.stringify({ name: "Game", servePlaceIds: [7], tree: { $className: "DataModel" } }));
    let agentOpen = 0;
    let agentUp = true;
    const reached = [];
    const copies = createTestCopies({
      dataRoot: path.join(root, "data"),
      rojo: { find: () => ({ project: { id: "g", name: "Game", projectPath: path.join(root, "game.project.json") } }) },
      rojoCommand: "rojo",
      luneCommand: "lune",
      credentials: () => ({ apiKey: "key", cookie: "" }),
      hubMachine: () => "win",
      playtestMachine: () => "agent",
      isConnected: (machine) => machine !== "agent" || agentUp,
      hostFor: (machine) => {
        reached.push(machine);
        const procs = machine === "agent" ? Array.from({ length: agentOpen }, (_, i) => ({ pid: i, file: `/Users/agent/.rag/places/game-20261029-15450${i}.rbxl` })) : [];
        return { host: { listStudioProcesses: async () => procs } };
      },
      limitFor: (machine) => ({ agent: 1, win: 1 })[machine] ?? null,
      launcher: { handleTool: async () => assert.fail("nothing to open") },
      fetchImpl: async () => new Response("{}", { status: 403 }),
    });
    const open = async (args) => (await copies.handleTool("open_test_copy", { project: "Game", ...args })).structuredContent;

    // Room on the playtest machine: it gets the copy (as far as the download).
    assert.equal((await open({})).stage, "build");
    assert.deepEqual(reached.splice(0), ["agent"]);

    // Full: an error, not the hub.
    agentOpen = 1;
    const full = await open({});
    assert.equal(full.ok, false);
    assert.match(full.error, /already has 1 test copies open/);
    assert.deepEqual(reached.splice(0), ["agent"]);

    // Down (the gateway just restarted, say): an error, not the hub.
    agentOpen = 0;
    agentUp = false;
    const down = await open({});
    assert.equal(down.ok, false);
    assert.match(down.error, /'agent' is not connected.*Do not playtest on the hub/);
    assert.deepEqual(reached.splice(0), []);

    // The hub by name is refused, up or down.
    for (const up of [false, true]) {
      agentUp = up;
      const hub = await open({ machine: "win" });
      assert.equal(hub.ok, false);
      assert.match(hub.error, /Playtests go to 'agent', never the hub/);
      // So is any other machine (someone's own PC).
      const other = await open({ machine: "igloo" });
      assert.equal(other.ok, false);
      assert.match(other.error, /Playtests go to 'agent' only, never 'igloo'/);
    }
    assert.deepEqual(reached.splice(0), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  }
});

test("test copy files are told apart from every other place file", () => {
  assert.ok(isTestCopyFile(String.raw`C:\Users\friend\AppData\Local\RAG\places\game-20261029-154501.rbxl`));
  assert.ok(isTestCopyFile("/Users/agent/.rag/places/my-obby-20261029-154501.rbxl"));
  assert.ok(isTestCopyFile(String.raw`C:\Users\me\AppData\Roaming\roblox-agent-gateway\places\copies\game-20261029-154501.rbxl`));
  assert.ok(!isTestCopyFile(String.raw`C:\Users\me\Documents\Games\Game-20261029-154501.rbxl`), "only from a places folder");
  assert.ok(!isTestCopyFile(String.raw`C:\Users\friend\AppData\Local\RAG\places\My Game.rbxl`), "only test copy names");
  assert.ok(!isTestCopyFile(null));
});

// Several agents at once: each test copy is one window, up to the machine's
// own limit if it has one, and closeCopy (close_studio's way to close a
// copy) closes only test copies and marks their launch closed.
test("test copies are limited per machine and closeCopy closes nothing else", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rag-copy-"));
  try {
    write(root, "game.project.json", JSON.stringify({ name: "Game", servePlaceIds: [7], tree: { $className: "DataModel" } }));
    const mine = "/Users/agent/.rag/places/game-20261029-154501.rbxl";
    const procs = [
      { pid: 11, file: mine },
      { pid: 12, file: "/Users/agent/.rag/places/game-20261029-154502.rbxl" },
      { pid: 13, file: "/Users/agent/Games/Mine.rbxl" },
      { pid: 14, file: null },
    ];
    const stopped = [];
    const marked = [];
    const launches = {
      "agent:copy": { machine: "agent", place: { file: mine }, pid: 11, testCopy: true },
      "agent:user": { machine: "agent", place: { file: "/Users/agent/Games/Mine.rbxl" }, pid: 13, testCopy: false },
      "agent:gone": { machine: "agent", place: { file: "/Users/agent/.rag/places/game-20261029-100000.rbxl" }, pid: 99, testCopy: true },
    };
    const copies = createTestCopies({
      dataRoot: path.join(root, "data"),
      rojo: { find: () => ({ project: { id: "g", name: "Game", projectPath: path.join(root, "game.project.json") } }) },
      rojoCommand: "rojo",
      luneCommand: "lune",
      credentials: () => ({ apiKey: "", cookie: "" }),
      hubMachine: () => "win",
      hostFor: () => ({ host: { listStudioProcesses: async () => procs, stopStudio: async (pid) => { stopped.push(pid); } } }),
      launcher: { openedAs: (id) => launches[id] || null, markClosed: (id) => { marked.push(id); }, handleTool: async () => assert.fail("nothing to open") },
      limitFor: (machine) => ({ agent: 2 })[machine] ?? null,
    });
    const call = async (name, args) => (await copies.handleTool(name, args)).structuredContent;

    const full = await call("open_test_copy", { project: "Game", machine: "agent" });
    assert.equal(full.ok, false);
    assert.match(full.error, /already has 2 test copies open, its limit.*close_studio/);
    // A machine without a limit takes any number: this one gets as far as the download.
    const unlimited = await call("open_test_copy", { project: "Game", machine: "example-pc" });
    assert.equal(unlimited.stage, "build");

    assert.deepEqual(copies.testCopyOf("agent:copy"), { machine: "agent", file: mine, pid: 11 });
    assert.equal(copies.testCopyOf("agent:user"), null);

    assert.deepEqual(copies.TOOLS.map((tool) => tool.name), ["open_test_copy"], "closing is close_studio's");
    await assert.rejects(copies.handleTool("close_test_copy", { target_studio_id: "agent:copy" }), /Unknown test copy tool/);
    const close = async (id) => (await copies.closeCopy(id)).structuredContent;

    const refused = await close("agent:user");
    assert.equal(refused.ok, false);
    assert.match(refused.error, /not a test copy/);
    assert.equal((await close("agent:unknown")).ok, false);

    assert.deepEqual(await close("agent:copy"), { ok: true, target_studio_id: "agent:copy", closed: true, pid: 11 });
    const gone = await close("agent:gone");
    assert.equal(gone.closed, false);
    assert.deepEqual(stopped, [11], "only the copy's own process was stopped");
    assert.deepEqual(marked, ["agent:copy", "agent:gone"], "a closed copy's launch is settled closed, found closed or closed now");
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  }
});

test("copies left unused, and copy windows that never connected, are closed", async () => {
  const used = "/Users/agent/.rag/places/game-20261030-010000.rbxl";
  const idle = "/Users/agent/.rag/places/game-20261030-010001.rbxl";
  const stray = "/Users/agent/.rag/places/game-20261030-010002.rbxl";
  let procs = [{ pid: 1, file: used }, { pid: 2, file: idle }, { pid: 3, file: stray }, { pid: 4, file: "/Users/agent/Games/Mine.rbxl" }];
  const stopped = [];
  const launches = {
    "agent:used": { machine: "agent", place: { file: used }, pid: 1, testCopy: true },
    "agent:idle": { machine: "agent", place: { file: idle }, pid: 2, testCopy: true },
    "agent:user": { machine: "agent", place: { file: "/Users/agent/Games/Mine.rbxl" }, pid: 4 },
  };
  const copies = createTestCopies({
    dataRoot: os.tmpdir(),
    rojo: { find: () => ({ error: "unused" }) },
    rojoCommand: "rojo",
    luneCommand: "lune",
    credentials: () => ({ apiKey: "", cookie: "" }),
    hubMachine: () => "win",
    hostFor: () => ({ host: {
      listStudioProcesses: async () => procs,
      stopStudio: async (pid, { file }) => { stopped.push({ pid, file }); procs = procs.filter((p) => p.pid !== pid); },
    } }),
    launcher: { openedAs: (id) => launches[id] || null, markClosed: () => {} },
    config: { idleCloseMinutes: 15 },
  });
  const studios = Object.keys(launches).map((id) => ({ target_studio_id: id }));
  const min = 60_000;
  const t0 = Date.now();

  assert.deepEqual(await copies.closeIdle(studios, { machines: ["agent"], now: t0 }), [], "first sight starts the clock");
  copies.touch("agent:used", t0 + 5 * min);
  copies.touch("agent:user", t0 + 5 * min);
  assert.deepEqual((await copies.closeIdle(studios, { machines: ["agent"], now: t0 + 14 * min })).map((c) => c.pid), [3], "the stray window goes after strayCloseMinutes");
  const later = t0 + 16 * min;
  const closed = await copies.closeIdle(studios, { machines: ["agent"], now: later });
  assert.deepEqual(stopped, [{ pid: 3, file: stray }, { pid: 2, file: idle }], "the stray window and the unused copy go, with their files; the used copy and the user's Studio stay");
  assert.equal(closed.length, 1);

  const off = createTestCopies({ dataRoot: os.tmpdir(), rojo: {}, credentials: () => ({}), hubMachine: () => "win", hostFor: () => assert.fail("never asked"), launcher: { openedAs: () => null }, config: { idleCloseMinutes: 0, strayCloseMinutes: 0, unresponsiveCloseMinutes: 0 } });
  assert.deepEqual(await off.closeIdle(studios, { machines: ["agent"], now: later }), [], "0 turns it off");
});

test("a machine's test copy limit is a whole number above 0, or none", () => {
  assert.equal(testCopyLimit(4), 4);
  assert.equal(testCopyLimit("3"), 3);
  for (const none of [undefined, null, "", 0, -1, 2.5, "x"]) assert.equal(testCopyLimit(none), null);
});
