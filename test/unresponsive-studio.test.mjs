import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(TEST_DIR);
const MOCK = path.join(TEST_DIR, "mock-studio-backend.mjs");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const reservePort = () => new Promise((resolve, reject) => {
  const socket = net.createServer();
  socket.once("error", reject);
  socket.listen(0, "127.0.0.1", () => {
    const { port } = socket.address();
    socket.close((error) => error ? reject(error) : resolve(port));
  });
});

const jsonText = (result) => JSON.parse(result.content.find((item) => item.type === "text").text);
const allText = (result) => result.content.map((item) => item.text).join("\n");

// Short timings so a Studio that never answers is found out in well under a
// second; the real defaults are 8 s probes and 90 s calls.
const HEALTH = { probeTimeoutMs: 700, callTimeoutMs: 1500, quarantineMs: 300, maxQuarantineMs: 600 };
const place = (id) => ({ placeId: id, universeId: id + 1000, creatorId: 14, creatorType: "User", name: `Place ${id}` });

test("one Studio that never answers is quarantined on its own; the rest of its machine keeps working", { timeout: 60_000 }, async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-health-test-"));
  const port = await reservePort();
  const fixture = path.join(dataRoot, "processes.json");
  // The "test" machine's Studio processes: every listed Studio but delta has
  // something that claims its process (place id, window title), so the one
  // left over must be delta's.
  await writeFile(fixture, JSON.stringify({
    test: [
      { pid: 101, age: 3600, title: null, file: null, placeId: 1000, commandLine: "" },
      { pid: 102, age: 3600, title: null, file: null, placeId: 1001, commandLine: "" },
      { pid: 103, age: 3600, title: "Gamma - Roblox Studio", file: null, placeId: null, commandLine: "" },
      { pid: 104, age: 3600, title: "Epsilon - Roblox Studio", file: null, placeId: null, commandLine: "" },
      { pid: 105, age: 3600, title: null, file: null, placeId: 1005, commandLine: "" },
      { pid: 4242, age: 900, title: null, file: null, placeId: null, commandLine: "RobloxStudio" },
    ],
  }));
  const backend = (name, env) => ({ name, label: name, command: process.execPath, args: [MOCK], enabled: true, env });
  await writeFile(path.join(dataRoot, "config.json"), JSON.stringify({
    port,
    transfer: { tailscale: false }, // a test gateway must never publish to the real tailnet
    health: HEALTH,
    backends: [
      // alpha/beta/gamma answer at once; delta never answers (and has no
      // title); epsilon answers only after 1.2 s; zeta is slow but in time.
      backend("test", { MOCK_EXTRA_STUDIOS: JSON.stringify([
        { id: "delta", stuck: true, place: place(1004) },
        { id: "epsilon", name: "Epsilon", delayMs: 1200 },
        { id: "zeta", name: "Zeta", delayMs: 250, place: place(1005) },
      ]) }),
      // The only Studio on this machine is stuck.
      backend("lonely", { MOCK_ONLY_EXTRA: "1", MOCK_EXTRA_STUDIOS: JSON.stringify([{ id: "solo", stuck: true }]) }),
      // This machine's MCP server itself stops answering (pings hang).
      backend("wedged", { MOCK_HANG_PING: "1", MOCK_EXTRA_STUDIOS: JSON.stringify([{ id: "stuck", stuck: true }]) }),
    ],
    disabledTools: [],
  }, null, 2));

  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: { ...process.env, STUDIO_GATEWAY_DATA_DIR: dataRoot, STUDIO_GATEWAY_SKIP_IMPORT: "1", STUDIO_GATEWAY_PROCESS_FIXTURE: fixture },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const baseUrl = `http://127.0.0.1:${port}`;
  const status = async () => (await fetch(`${baseUrl}/api/status`)).json();
  const machine = async (name) => (await status()).backends.find((b) => b.name === name);
  const client = new Client({ name: "unresponsive-studio-test", version: "1.0.0" });
  const call = (name, args) => client.callTool({ name, arguments: args });
  const timed = async (promise) => { const started = Date.now(); const result = await promise; return { result, ms: Date.now() - started }; };
  const list = async () => {
    const { result, ms } = await timed(call("list_roblox_studios", {}));
    const studios = Object.fromEntries(jsonText(result).studios.map((s) => [s.target_studio_id, s]));
    return { studios, ms };
  };
  const waitFor = async (what, check, ms = 8000) => {
    const deadline = Date.now() + ms;
    for (;;) {
      const value = await check();
      if (value) return value;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await sleep(100);
    }
  };

  try {
    await waitFor("every machine to connect", async () => {
      if (child.exitCode !== null) throw new Error(`gateway exited with code ${child.exitCode}`);
      try { return (await status()).backends.every((b) => b.state === "connected"); } catch { return false; }
    });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));

    // --- The first listing waits at most one short probe for the stuck Studio.
    const first = await list();
    assert.ok(first.ms < 3000, `the first listing should return within one probe timeout (took ${first.ms}ms)`);
    const delta = first.studios["test:delta"];
    assert.equal(delta.state, "unresponsive");
    assert.equal(delta.place, null);
    assert.match(delta.lastError, /timed out|no answer/i);
    assert.ok(Date.parse(delta.since) <= Date.now());
    assert.match(delta.note, /fail fast/);
    // Named from the machine's processes, never just the GUID.
    assert.deepEqual(delta.identity, { pid: 4242, processUptimeSeconds: 900 });
    assert.match(delta.name, /^Unresponsive Studio \(pid 4242 up 15m, listed for \d+s\)$/);
    assert.equal(first.studios["test:epsilon"].state, "unresponsive", "a Studio that answers only after the probe timeout is unresponsive");
    assert.equal(first.studios["test:epsilon"].name, "Epsilon");
    assert.equal(first.studios["test:zeta"].state, "ok", "a slow Studio that answers in time is not unresponsive");
    assert.equal(first.studios["test:zeta"].place.placeId, 1005);
    assert.equal(first.studios["test:alpha"].state, "ok");
    assert.equal(first.studios["test:alpha"].place.placeId, 1000);
    assert.match(first.studios["lonely:solo"].name, /^Unresponsive Studio \(listed for \d+s\)$/);

    // --- One more timeout (the immediate re-check) quarantines it.
    await waitFor("delta to be quarantined", async () => (await status()).studios.find((s) => s.targetStudioId === "test:delta" && s.quarantined));

    // --- Calls to it fail fast with an actionable message.
    const luau = await timed(call("execute_luau", { target_studio_id: "test:delta", datamodel_type: "Edit", code: "return 1" }));
    assert.ok(luau.ms < 500, `a quarantined Studio must fail fast (took ${luau.ms}ms)`);
    assert.equal(luau.result.isError, true);
    assert.match(allText(luau.result), /Studio test:delta is not responding: likely loading, a modal dialog, or a busy main thread/);
    assert.match(allText(luau.result), /Quarantined until \d{4}-/);

    // --- get_studio_state says "connected but not responding" instead of timing out.
    const state = await timed(call("get_studio_state", { target_studio_id: "test:delta" }));
    assert.ok(state.ms < 500, `get_studio_state must answer fast (took ${state.ms}ms)`);
    assert.match(allText(state.result), /is connected \(listed by machine 'test''s Studio MCP server since .*\) but not responding/);

    // --- The healthy Studios on the same machine keep working, and repeated
    // listings neither wait on the stuck Studio nor restart the machine.
    const uptimeBefore = (await machine("test")).uptimeMs;
    for (let i = 0; i < 5; i++) {
      const again = await list();
      assert.ok(again.ms < 1500, `listing ${i + 2} took ${again.ms}ms`);
      assert.equal(again.studios["test:delta"].state, "unresponsive");
      assert.ok(again.studios["test:delta"].quarantinedUntil);
      const echo = await timed(call("echo_active", { target_studio_id: "test:alpha", marker: `m${i}` }));
      assert.equal(jsonText(echo.result).activeStudio, "alpha");
      assert.ok(echo.ms < 500);
    }
    const testMachine = await machine("test");
    assert.ok(testMachine.uptimeMs > uptimeBefore, "the machine's backend must keep its uptime");
    assert.equal(testMachine.restarts, 0);
    assert.equal(testMachine.lastRestart, null);
    assert.equal(testMachine.unresponsiveStudios, 2, "delta and epsilon");

    // --- gateway_status reports the Studio's state, since, and last error.
    const gatewayStatus = jsonText(await call("gateway_status", {}));
    const reported = gatewayStatus.unresponsiveStudios.find((s) => s.targetStudioId === "test:delta");
    assert.equal(reported.state, "unresponsive");
    assert.ok(reported.since && reported.lastError && reported.quarantinedUntil);
    assert.ok(reported.listedSince);

    // --- A Studio that starts answering rejoins by itself.
    await call("mock_set_responsiveness", { target_studio_id: "test:alpha", studio: "epsilon", delay_ms: 0 });
    await waitFor("epsilon to rejoin", async () => (await list()).studios["test:epsilon"].state === "ok");
    assert.equal(jsonText(await call("echo_active", { target_studio_id: "test:epsilon", marker: "back" })).activeStudio, "epsilon");
    await call("mock_set_responsiveness", { target_studio_id: "test:alpha", studio: "delta", stuck: false });
    const rejoined = await waitFor("delta to rejoin with its place", async () => {
      const s = (await list()).studios["test:delta"];
      return s.state === "ok" && s.place ? s : null;
    });
    assert.equal(rejoined.place.placeId, 1004);
    assert.equal(rejoined.name, "Place 1004", "once it answers, its place names it");

    // --- A full-length call timeout quarantines at once; meanwhile the last
    // good place is shown, marked stale.
    await call("mock_set_responsiveness", { target_studio_id: "test:beta", studio: "alpha", stuck: true });
    const slow = await timed(call("execute_luau", { target_studio_id: "test:alpha", datamodel_type: "Edit", code: "return 1" }));
    assert.ok(slow.ms < 4000, `took ${slow.ms}ms`);
    assert.match(allText(slow.result), /got no answer from test:alpha within 2s; the request was cancelled and not repeated/);
    assert.match(allText(slow.result), /now quarantined/);
    assert.match(allText(slow.result), /backend was not restarted/);
    const staleAlpha = (await list()).studios["test:alpha"];
    assert.equal(staleAlpha.state, "unresponsive");
    assert.equal(staleAlpha.name, "Alpha");
    assert.deepEqual(staleAlpha.place, { placeId: 1000, universeId: 2000, creatorType: "User", creatorId: 11, stale: true });
    await call("mock_set_responsiveness", { target_studio_id: "test:beta", studio: "alpha", stuck: false });
    await waitFor("alpha to rejoin", async () => (await list()).studios["test:alpha"].state === "ok");
    assert.equal((await machine("test")).restarts, 0, "nothing on the mixed machine ever restarted its backend");

    // --- A machine whose every Studio is stuck is restarted, once, with a reason.
    const lonely = await waitFor("the all-stuck restart", async () => { const m = await machine("lonely"); return m.lastRestart ? m : null; });
    assert.match(lonely.lastRestart.reason, /every Studio on this machine \(1\) stopped responding/);
    assert.equal(lonely.lastRestart.triggeringCall.targetStudioId, "lonely:solo");
    assert.ok(Date.parse(lonely.lastRestart.at) <= Date.now());
    await sleep(1500);
    assert.equal((await machine("lonely")).restarts, 1, "the all-stuck restart has a cooldown");

    // --- A machine whose MCP server stops answering pings is restarted.
    const wedged = await waitFor("the dead-backend restart", async () => { const m = await machine("wedged"); return m.lastRestart ? m : null; }, 15_000);
    assert.match(wedged.lastRestart.reason, /backend did not answer a ping within 5s after '.+' on wedged:stuck timed out/);
    assert.equal(wedged.lastRestart.triggeringCall.targetStudioId, "wedged:stuck");
  } catch (error) {
    error.message += `\nGateway output:\n${output}`;
    throw error;
  } finally {
    await client.close().catch(() => {});
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once("exit", resolve));
    }
    await rm(dataRoot, { recursive: true, force: true });
  }
});
