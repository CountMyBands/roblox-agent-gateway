import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createCallHistory, normalizeIntent, sanitizeArgs } from "../lib/call-history.js";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(TEST_DIR);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ok = (text) => ({ content: [{ type: "text", text }], isError: false });

test("keeps what a call did without whole scripts or payloads", () => {
  const args = sanitizeArgs({ code: "x".repeat(5000), paths: Array.from({ length: 30 }, (_, i) => `p${i}`), deep: { a: { b: { c: { d: 1 } } } } });
  assert.match(args.code, /^x{400}… \(5000 chars\)$/);
  assert.equal(args.paths.length, 21);
  assert.equal(args.paths.at(-1), "… 10 more");
  assert.equal(args.deep.a.b, "{…}");
  assert.equal(normalizeIntent("  Start a   playtest\n to check the door  "), "Start a playtest to check the door");
  assert.equal(normalizeIntent(""), null);
  assert.equal(normalizeIntent(42), null);
});

test("records running and finished calls, newest first, and reads them back after a restart", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "call-history-test-"));
  const file = path.join(dir, "history.jsonl");
  try {
    const describe = (tool, args) => ({ machine: "win", machineLabel: "Windows PC", targetStudioId: args.target_studio_id || null, place: { name: "Obby", placeId: 7 } });
    const history = createCallHistory({ file, describe, isRead: (tool) => tool === "get_studio_state" });
    const play = history.start("start_stop_play", { target_studio_id: "win:a", is_start: true }, "Check the door opens");
    const read = history.start("get_studio_state", { target_studio_id: "win:a" });
    let listed = history.list();
    assert.deepEqual(listed.map((e) => [e.tool, e.status]), [["get_studio_state", "running"], ["start_stop_play", "running"]]);
    assert.equal(history.runningCount, 2);

    history.finish(play, ok("Play mode is READY"));
    history.finish(read, { content: [{ type: "text", text: "Studio not responding" }], isError: true });
    listed = history.list();
    const [readEntry, playEntry] = listed;
    assert.equal(history.runningCount, 0);
    assert.equal(playEntry.intent, "Check the door opens");
    assert.equal(playEntry.status, "ok");
    assert.equal(playEntry.preview, "Play mode is READY");
    assert.deepEqual(playEntry.args, { is_start: true }, "the target is recorded on its own, not among the args");
    assert.equal(playEntry.targetStudioId, "win:a");
    assert.equal(playEntry.machineLabel, "Windows PC");
    assert.deepEqual(playEntry.place, { name: "Obby", placeId: 7 });
    assert.equal(readEntry.status, "error");
    assert.equal(readEntry.read, true);
    assert.equal(readEntry.intent, null);

    await sleep(100); // appends are asynchronous
    const again = createCallHistory({ file, describe });
    assert.deepEqual(again.list().map((e) => e.id), listed.map((e) => e.id));
    const next = again.start("execute_luau", { target_studio_id: "win:a" }, "x");
    assert.ok(next > playEntry.id && next > readEntry.id, "ids keep counting up across restarts");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const reservePort = () => new Promise((resolve, reject) => {
  const socket = net.createServer();
  socket.once("error", reject);
  socket.listen(0, "127.0.0.1", () => {
    const { port } = socket.address();
    socket.close((error) => error ? reject(error) : resolve(port));
  });
});

async function startGateway(dataRoot, port) {
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: { ...process.env, STUDIO_GATEWAY_DATA_DIR: dataRoot, STUDIO_GATEWAY_SKIP_IMPORT: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const baseUrl = `http://127.0.0.1:${port}`;
  for (let attempt = 0; ; attempt++) {
    if (child.exitCode !== null) throw new Error(`gateway exited with code ${child.exitCode}\n${output}`);
    try {
      const status = await (await fetch(`${baseUrl}/api/status`)).json();
      if (status.backends[0]?.state === "connected") break;
    } catch {}
    if (attempt > 150) throw new Error(`gateway did not become ready\n${output}`);
    await sleep(50);
  }
  const client = new Client({ name: "call-history-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));
  return {
    client,
    baseUrl,
    output: () => output,
    async stop() {
      await client.close().catch(() => {});
      child.kill();
      await new Promise((resolve) => child.once("exit", resolve));
    },
  };
}

test("every agent call lands in the history with its intent, device and place, and the intent never reaches the backend", { timeout: 40_000 }, async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-history-test-"));
  const port = await reservePort();
  await writeFile(path.join(dataRoot, "config.json"), JSON.stringify({
    port,
    transfer: { port: await reservePort(), tailscale: false }, // a test gateway must never publish to the real tailnet
    backends: [{ name: "test", label: "Test machine", command: process.execPath, args: [path.join(TEST_DIR, "mock-studio-backend.mjs")], enabled: true }],
    disabledTools: [],
  }, null, 2));
  let gw = await startGateway(dataRoot, port);
  try {
    const tools = (await gw.client.listTools()).tools;
    const byName = (name) => tools.find((tool) => tool.name === name);
    assert.ok(byName("start_stop_play").inputSchema.required.includes("intent"), "changing something requires a reason");
    assert.ok(byName("open_place").inputSchema.required.includes("intent"), "gateway tools take one too");
    assert.equal(byName("get_studio_state").inputSchema.required.includes("intent"), false, "a read does not need one");
    assert.equal(byName("get_studio_state").inputSchema.properties.intent.type, "string");

    // Wait for the place behind test:alpha to be read, as an agent would see it.
    for (let attempt = 0; attempt < 60; attempt++) {
      const listing = JSON.parse((await gw.client.callTool({ name: "list_roblox_studios", arguments: {} })).content[0].text);
      if (listing.studios.find((s) => s.target_studio_id === "test:alpha")?.place) break;
      await sleep(100);
    }

    const echo = await gw.client.callTool({ name: "echo_active", arguments: { target_studio_id: "test:alpha", marker: "m", intent: "Check which Studio answers" } });
    assert.equal(echo.isError, false, echo.content[0].text);
    const play = await gw.client.callTool({ name: "start_stop_play", arguments: { target_studio_id: "test:alpha", is_start: true, intent: "Playtest the door" } });
    assert.equal(/unexpected argument 'intent'/.test(play.content[0].text), false, "the backend must never see intent");
    // A read without a reason is fine.
    const state = await gw.client.callTool({ name: "get_studio_state", arguments: { target_studio_id: "test:alpha" } });
    assert.equal(/unexpected argument/.test(state.content[0].text), false);

    const { entries } = await (await fetch(`${gw.baseUrl}/api/history`)).json();
    const playEntry = entries.find((e) => e.tool === "start_stop_play");
    assert.equal(playEntry.intent, "Playtest the door");
    assert.equal(playEntry.machine, "test");
    assert.equal(playEntry.machineLabel, "Test machine");
    assert.equal(playEntry.targetStudioId, "test:alpha");
    assert.deepEqual(playEntry.place, { name: "Alpha Place", placeId: 1000, universeId: 2000 });
    assert.deepEqual(playEntry.args, { is_start: true });
    const echoEntry = entries.find((e) => e.tool === "echo_active");
    assert.equal(echoEntry.intent, "Check which Studio answers");
    assert.equal(echoEntry.status, "ok");
    assert.ok(entries.find((e) => e.tool === "list_roblox_studios")?.read, "list_roblox_studios is a read");
    assert.equal(entries.find((e) => e.tool === "get_studio_state").intent, null);
    // The gateway's own place probes run execute_luau; they are not agent calls.
    assert.equal(entries.some((e) => e.tool === "execute_luau"), false);

    // The history outlives the process.
    await sleep(200);
    assert.match(await readFile(path.join(dataRoot, "logs", "history.jsonl"), "utf8"), /Playtest the door/);
    await gw.stop();
    gw = await startGateway(dataRoot, port);
    const after = (await (await fetch(`${gw.baseUrl}/api/history`)).json()).entries;
    assert.equal(after.find((e) => e.tool === "start_stop_play")?.intent, "Playtest the door");
  } catch (error) {
    error.message += `\nGateway output:\n${gw.output()}`;
    throw error;
  } finally {
    await gw.stop();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test("play on a window that just connected waits until it has loaded", { timeout: 40_000 }, async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-warmup-test-"));
  const port = await reservePort();
  await writeFile(path.join(dataRoot, "config.json"), JSON.stringify({
    port,
    transfer: { port: await reservePort(), tailscale: false },
    backends: [{ name: "test", label: "Test machine", command: process.execPath, args: [path.join(TEST_DIR, "mock-studio-backend.mjs")], enabled: true }],
    disabledTools: [],
    playWarmupSeconds: 3,
  }, null, 2));
  // The gateway opened test:alpha and it connected just now; test:beta was open before.
  const now = Date.now();
  await writeFile(path.join(dataRoot, "launches.json"), JSON.stringify({ records: [
    { key: "test|place:1000", machine: "test", place: { place_id: 1000 }, launched: true, pid: 1, launchedAt: now - 5000, outcome: "connected", outcomeAt: now, message: null, targetStudioId: "test:alpha" },
  ] }));
  const gw = await startGateway(dataRoot, port);
  try {
    const play = (id) => gw.client.callTool({ name: "start_stop_play", arguments: { target_studio_id: id, is_start: true, intent: "Playtest the door" } });
    const young = await play("test:alpha");
    assert.match(young.content.map((c) => c.text).join(" "), /held this start for [1-3]s/);
    const old = await play("test:beta");
    assert.doesNotMatch(old.content.map((c) => c.text).join(" "), /held this start/, "a window open since the gateway started is not held");
  } catch (error) {
    error.message += `\nGateway output:\n${gw.output()}`;
    throw error;
  } finally {
    await gw.stop();
    await rm(dataRoot, { recursive: true, force: true });
  }
});
