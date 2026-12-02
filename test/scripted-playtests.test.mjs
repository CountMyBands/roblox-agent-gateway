import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { caseLine, discoverTests, injectLuau, luauLongString, partition, reportMarkdown, requestLuau, suiteNames, summarize } from "../lib/scripted-playtests.js";
import { createPlaytestQueue } from "../lib/playtest-queue.js";

test("a Luau long string is never closed early by the text inside it", () => {
  assert.equal(luauLongString("plain"), "[[\nplain]]");
  // A trailing "]" would close "]]" one character early.
  assert.equal(luauLongString('["Round"]'), '[=[\n["Round"]]=]');
  assert.equal(luauLongString("a ]] b"), "[=[\na ]] b]=]");
  assert.equal(luauLongString("a ]] b ]=] c"), "[==[\na ]] b ]=] c]==]");
  // The request carries suite names through one.
  assert.match(requestLuau("rp_1", ["Round", "Sprint"]), /JSONDecode\(\[=\[\n\["Round","Sprint"\]\]=\]\)/);
});

test("suites are spread evenly over at most as many copies as there are suites", () => {
  assert.deepEqual(partition(["A", "B", "C"], 2), [["A", "C"], ["B"]]);
  assert.deepEqual(partition(["A"], 3), [["A"]]);
  assert.deepEqual(partition([], 3), [[]]);
});

test("a repo's harness, units and suites are found on disk, Runner through the Controller's link", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rp-discover-"));
  try {
    const framework = path.join(root, "Framework", "PlayTest");
    fs.mkdirSync(framework, { recursive: true });
    fs.writeFileSync(path.join(framework, "Controller.lua"), "-- controller");
    fs.writeFileSync(path.join(framework, "Runner.lua"), "-- runner");
    const game = path.join(root, "Game");
    const server = path.join(game, "src/Common/Server/Services/Core/PlayTest");
    const client = path.join(game, "src/Common/Client/Controllers/Core/PlayTest");
    fs.mkdirSync(path.join(server, "Units"), { recursive: true });
    fs.mkdirSync(path.join(server, "Suites"), { recursive: true });
    fs.mkdirSync(path.join(client, "Suites"), { recursive: true });
    fs.writeFileSync(path.join(server, "Service.lua"), "-- service");
    let linked = true;
    try { fs.symlinkSync(path.join(framework, "Controller.lua"), path.join(client, "Controller.lua"), "file"); }
    catch { linked = false; fs.writeFileSync(path.join(client, "Controller.lua"), "-- controller"); fs.writeFileSync(path.join(client, "Runner.lua"), "-- runner"); }
    fs.writeFileSync(path.join(server, "Units", "Roll.lua"), "return function(t) end");
    fs.writeFileSync(path.join(server, "Suites", "Round.lua"), "return function(t) end");
    fs.writeFileSync(path.join(server, "Suites", "Helper.server.lua"), "-- not a module");
    fs.writeFileSync(path.join(client, "Suites", "Round.lua"), "return function(t) end");
    fs.writeFileSync(path.join(client, "Suites", "Sprint.luau"), "return function(t) end");

    const tests = discoverTests(game);
    assert.equal(tests.harness.Service, "-- service");
    assert.equal(tests.harness.Runner, "-- runner", linked ? "Runner found beside the linked Controller" : "Runner found beside the Controller");
    assert.deepEqual(tests.units.map((u) => u.name), ["Roll"]);
    assert.deepEqual(tests.serverSuites.map((s) => s.name), ["Round"]);
    assert.deepEqual(suiteNames(tests), ["Round", "Sprint"]);
    const code = injectLuau(tests);
    assert.match(code, /"Server","Units","Roll"/);
    assert.match(code, /"Client","Suites","Sprint"/);
    assert.doesNotMatch(code, /Helper/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("results read as one line per case, failures first in the report", () => {
  const units = { Seconds: 0.2, Cases: [{ Suite: "Roll", Case: "picks", Status: "pass", Seconds: 0 }] };
  const suites = { Seconds: 2.4, Cases: [
    { Suite: "Round", Case: "counts down", Side: "Server", Status: "pass", Seconds: 2.01, Metrics: { SecondsLeft: 13.8 } },
    { Suite: "Sprint", Case: "raises WalkSpeed", Side: "Client", Status: "fail", Seconds: 5, Message: "expected 24, got 16\nstack" },
  ] };
  assert.equal(caseLine(suites.Cases[0]), "PASS Round > counts down (2.01s) SecondsLeft=13.8");
  assert.equal(caseLine(suites.Cases[1]), "FAIL Sprint > raises WalkSpeed [Client] (5s): expected 24, got 16");
  const summary = summarize("Suites", [suites]);
  assert.equal(summary.passed, 1);
  assert.equal(summary.failed, 1);
  assert.equal(summary.failures[0].trace, "expected 24, got 16\nstack");
  const markdown = reportMarkdown([
    { project: { name: "Passing Game" }, ok: true, units: summarize("Units", [units]), seconds: 10 },
    { project: { name: "Failing Game" }, ok: false, suites: summary, seconds: 20 },
    { project: { name: "Bare Game" }, ok: true, untested: "no PlayTest/Units or PlayTest/Suites modules" },
  ]);
  assert.ok(markdown.indexOf("Failing Game") < markdown.indexOf("Passing Game"), "failures first");
  assert.match(markdown, /- FAIL Sprint > raises WalkSpeed/);
  assert.match(markdown, /No tests yet/);
});

test("a playtest holder whose Studio is gone is cleared, named or picked", async () => {
  let open = true;
  let mode = "Edit";
  const studio = {
    parseTargetStudioId: (id) => ({ fullId: id, machine: id.split(":")[0] }),
    studioState: async () => (open ? { mode, available: mode === "Edit" ? ["Edit"] : ["Client", "Server"] } : null),
    studioClosed: async () => !open,
    playtestCandidates: async () => [],
  };
  const queue = createPlaytestQueue({ studio, config: { pollMs: 60_000 } });
  try {
    const target = "agent:gone";
    const call = async (args) => JSON.parse((await queue.handleTool("wait_for_playtest", args)).content[0].text);
    const turn = await call({ target_studio_id: target, wait_seconds: 0 });
    assert.equal(turn.status, "granted");
    queue.beforePlay(target, true);
    mode = "Play";
    queue.afterPlay(target, true, true);
    assert.equal(queue.summary()[target].holder.state, "playing");

    // The window closes without its playtest being stopped: the sweep ends the turn.
    open = false;
    await queue.sweep();
    assert.equal(queue.summary()[target]?.holder ?? null, null);

    // And when the gateway sees it leave the list first, at once.
    open = true; mode = "Edit";
    const again = await call({ target_studio_id: target, wait_seconds: 0 });
    assert.equal(again.status, "granted");
    queue.studioGone(target);
    assert.equal(queue.summary()[target], undefined);
  } finally {
    queue.shutdown();
  }
});
