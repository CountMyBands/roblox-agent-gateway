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

const reservePort = () => new Promise((resolve, reject) => {
  const socket = net.createServer();
  socket.once("error", reject);
  socket.listen(0, "127.0.0.1", () => {
    const { port } = socket.address();
    socket.close((error) => error ? reject(error) : resolve(port));
  });
});

const waitForGateway = async (url, child) => {
  let lastError;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`gateway exited with code ${child.exitCode}`);
    try {
      const response = await fetch(`${url}/api/status`);
      if (response.ok) {
        const status = await response.json();
        if (status.backends[0]?.state === "connected") return;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw lastError || new Error("gateway did not become ready");
};

const textOf = (result) => result.content.filter((item) => item.type === "text").map((item) => item.text).join("\n");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("agents queue for a Studio's playtest, take turns, and abandoned tickets never block the queue, without enforcing anything", { timeout: 90_000 }, async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-playtest-"));
  const port = await reservePort();
  await writeFile(path.join(dataRoot, "config.json"), JSON.stringify({
    port,
    transfer: { tailscale: false }, // a test gateway must never publish to the real tailnet
    backends: [{ name: "test", label: "Test machine", command: process.execPath, args: [path.join(TEST_DIR, "mock-studio-backend.mjs")], enabled: true }],
    disabledTools: [],
    playtest: { pollMs: 200, waitingTtlMs: 1500, grantTtlMs: 1500, waitMs: 20_000, maxWaitMs: 20_000 },
  }, null, 2));
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: { ...process.env, STUDIO_GATEWAY_DATA_DIR: dataRoot, STUDIO_GATEWAY_SKIP_IMPORT: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });

  const client = new Client({ name: "playtest-queue-test", version: "1.0.0" });
  const call = (name, args) => client.callTool({ name, arguments: args }, undefined, { timeout: 60_000 });
  const wait = async (args) => {
    const result = await call("wait_for_playtest", args);
    return { ...JSON.parse(textOf(result)), isError: result.isError };
  };
  const play = (target, is_start) => call("start_stop_play", { target_studio_id: target, is_start });
  const queues = async () => JSON.parse(textOf(await call("gateway_status", {}))).playtests;
  const until = async (check, what, timeoutMs = 10_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await check()) return;
      await sleep(100);
    }
    throw new Error(`timed out waiting for ${what}`);
  };

  try {
    const baseUrl = `http://127.0.0.1:${port}`;
    await waitForGateway(baseUrl, child);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));

    const catalog = await client.listTools();
    assert.ok(catalog.tools.some((tool) => tool.name === "wait_for_playtest"));
    assert.ok(!catalog.tools.some((tool) => tool.name.startsWith("jev_")), "the Jev tools are gone");
    const playTool = catalog.tools.find((tool) => tool.name === "start_stop_play");
    assert.equal(playTool.inputSchema.properties.playtest_ticket, undefined, "start_stop_play is untouched");

    // --- Two agents on one Studio: the first gets its turn, the second waits.
    const alpha = "test:alpha";
    const first = await wait({ target_studio_id: alpha, label: "agent A" });
    assert.equal(first.status, "granted", JSON.stringify(first));
    assert.match(first.ticket, /^pt_[a-f0-9]{12}$/);
    assert.match(first.next, /YOUR TURN/);
    const second = await wait({ target_studio_id: alpha, label: "agent B", wait_seconds: 0 });
    assert.equal(second.status, "waiting");
    assert.equal(second.position, 1);
    assert.equal(second.holder.label, "agent A");
    assert.match(second.next, /STILL WAITING/);
    // Like a real agent, B keeps long-polling for its turn while A plays.
    const bTurn = wait({ target_studio_id: alpha, ticket: second.ticket, wait_seconds: 20 });

    const started = await play(alpha, true);
    assert.notEqual(started.isError, true, textOf(started));
    assert.match(textOf(started), /Play mode is READY/);
    assert.equal((await queues())[alpha].holder.state, "playing");
    const replay = await wait({ target_studio_id: alpha, ticket: first.ticket, wait_seconds: 0 });
    assert.equal(replay.status, "playing", "polling a current turn is idempotent");

    // Nothing is enforced: a call that ignores the queue still reaches Studio
    // (here it is refused by Studio itself, which is already playing).
    const ignored = await play(alpha, true);
    assert.equal(ignored.isError, true);
    assert.match(textOf(ignored), /already in play mode/);
    assert.doesNotMatch(textOf(ignored), /wait_for_playtest|queued/);

    // A stopping hands the Studio straight to B's pending long-poll.
    const stopped = await play(alpha, false);
    assert.notEqual(stopped.isError, true, textOf(stopped));
    const granted = await bTurn;
    assert.equal(granted.status, "granted", JSON.stringify(granted));
    assert.equal(granted.ticket, second.ticket);
    const over = await wait({ target_studio_id: alpha, ticket: first.ticket, wait_seconds: 0 });
    // The stop call or the watcher, whichever sees Edit first, ends the turn.
    assert.match(over.notes[0], /had ended \(the playtest ended \((play was stopped|Studio is back in Edit mode)\)\)/);
    await wait({ target_studio_id: alpha, ticket: over.ticket, release: true });

    // Giving a turn up empties the queue.
    const released = await wait({ target_studio_id: alpha, ticket: second.ticket, release: true });
    assert.equal(released.status, "released");
    await until(async () => !(await queues())[alpha], "the empty alpha queue to be swept");
    // A playtest started outside the queue is waited out, and says so - and
    // stopping it, by anyone, lets the queue move.
    assert.notEqual((await play(alpha, true)).isError, true);
    const outside = await wait({ target_studio_id: alpha, label: "agent C", wait_seconds: 0 });
    assert.equal(outside.status, "waiting");
    assert.equal(outside.holder, null);
    assert.match(outside.studio_note, /in Play mode.*back in Edit mode/s);
    const cWaits = wait({ target_studio_id: alpha, ticket: outside.ticket, wait_seconds: 20 });
    assert.notEqual((await play(alpha, false)).isError, true);
    assert.equal((await cWaits).status, "granted");
    await wait({ target_studio_id: alpha, ticket: outside.ticket, release: true });

    // --- A turn that is never started expires, and its agent is told.
    const beta = "test:beta";
    const idle = await wait({ target_studio_id: beta, wait_seconds: 0 });
    assert.equal(idle.status, "granted");
    await until(async () => !(await queues())[beta], "the unstarted turn to expire");
    const requeued = await wait({ target_studio_id: beta, ticket: idle.ticket, wait_seconds: 0 });
    assert.equal(requeued.status, "granted");
    assert.notEqual(requeued.ticket, idle.ticket);
    assert.match(requeued.notes[0], /turn expired: play was not started within 2s.*queued again/);
    await wait({ target_studio_id: beta, ticket: requeued.ticket, release: true });

    // --- A waiting ticket nobody polls loses its place.
    await call("mock_set_state", { target_studio_id: beta, mode: "Play", available: ["Client", "Server"] });
    const quiet = await wait({ target_studio_id: beta, wait_seconds: 0 });
    assert.equal(quiet.status, "waiting");
    await until(async () => !(await queues())[beta], "the unpolled ticket to be dropped");
    await call("mock_set_state", { target_studio_id: beta, mode: "Edit", available: ["Edit"] });
    const back = await wait({ target_studio_id: beta, ticket: quiet.ticket, wait_seconds: 0 });
    assert.equal(back.status, "granted");
    assert.match(back.notes[0], /dropped from the queue: not polled for 2s/);
    await wait({ target_studio_id: beta, ticket: back.ticket, release: true });

    // --- A turn ends when Studio is seen back in Edit, however it got there.
    const gamma = "test:gamma";
    const holder = await wait({ target_studio_id: gamma, label: "long runner", wait_seconds: 0 });
    assert.notEqual((await play(gamma, true)).isError, true);
    const next = wait({ target_studio_id: gamma, label: "next", wait_seconds: 20 });
    await call("mock_set_state", { target_studio_id: gamma, mode: "Edit", available: ["Edit"] });
    assert.equal((await next).status, "granted");
    const gone = await wait({ target_studio_id: gamma, ticket: holder.ticket, wait_seconds: 0 });
    assert.match(gone.notes[0], /Studio is back in Edit mode/);
  } catch (error) {
    error.message += `\nGateway output:\n${output}`;
    throw error;
  } finally {
    await client.close().catch(() => {});
    child.kill();
    await new Promise((resolve) => child.once("exit", resolve));
    await rm(dataRoot, { recursive: true, force: true });
  }
});
