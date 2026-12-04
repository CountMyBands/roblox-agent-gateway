import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DASHBOARD_ENV, DASHBOARD_HEADERS } from "./dashboard-token.mjs";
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
  for (let attempt = 0; attempt < 200; attempt++) {
    if (child.exitCode !== null) throw new Error(`gateway exited with code ${child.exitCode}`);
    try {
      const response = await fetch(`${url}/api/status`);
      if (response.ok) {
        const status = await response.json();
        if (status.backends.length && status.backends.every((b) => b.state === "connected")) return;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw lastError || new Error("gateway did not become ready");
};

const textOf = (result) => result.content.filter((item) => item.type === "text").map((item) => item.text).join("\n");

test("a Studio with Play turned off for agents refuses playtests at once, drops queued tickets, and is flagged in the listings", { timeout: 90_000 }, async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-play-disabled-"));
  const port = await reservePort();
  const mock = (name, label) => ({ name, label, command: process.execPath, args: [path.join(TEST_DIR, "mock-studio-backend.mjs")], enabled: true });
  await writeFile(path.join(dataRoot, "config.json"), JSON.stringify({
    port,
    transfer: { tailscale: false }, // a test gateway must never publish to the real tailnet
    backends: [mock("locked", "Locked machine"), mock("open", "Open machine")],
    disabledTools: ["locked:start_stop_play"],
    playtest: { pollMs: 200, waitingTtlMs: 5000, grantTtlMs: 5000, waitMs: 20_000, maxWaitMs: 20_000 },
  }, null, 2));
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: { ...process.env, ...DASHBOARD_ENV, STUDIO_GATEWAY_DATA_DIR: dataRoot, STUDIO_GATEWAY_SKIP_IMPORT: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });

  const client = new Client({ name: "play-disabled-test", version: "1.0.0" });
  const call = (name, args) => client.callTool({ name, arguments: args }, undefined, { timeout: 60_000 });
  const parsed = async (name, args) => {
    const result = await call(name, args);
    return { ...JSON.parse(textOf(result)), isError: result.isError };
  };
  const wait = (args) => parsed("wait_for_playtest", args);
  const status = async () => JSON.parse(textOf(await call("gateway_status", {})));
  const baseUrl = `http://127.0.0.1:${port}`;
  const setDisabled = async (disabled) => {
    const response = await fetch(`${baseUrl}/api/tools/enabled`, { method: "POST", headers: { "content-type": "application/json", ...DASHBOARD_HEADERS }, body: JSON.stringify({ disabled }) });
    assert.equal(response.status, 200);
  };
  const assertRefused = (reply, target) => {
    assert.equal(reply.isError, true, JSON.stringify(reply));
    assert.equal(reply.ok, false);
    assert.equal(reply.status, "refused");
    assert.equal(reply.reason, "play_disabled");
    assert.equal(reply.target_studio_id, target);
    assert.match(reply.error, /Play is turned off for agents on 'locked:alpha'/);
    assert.match(reply.error, /another Studio/);
    assert.match(reply.setting, /Tools page.*'locked:start_stop_play'/);
  };

  try {
    await waitForGateway(baseUrl, child);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));
    const locked = "locked:alpha";
    const open = "open:alpha";

    // --- The listings say where agents may play, before anyone queues.
    const listing = JSON.parse(textOf(await call("list_roblox_studios", {})));
    const entry = (id) => listing.studios.find((studio) => studio.target_studio_id === id);
    assert.equal(entry(locked).agentPlay, false);
    // The note is said once for the listing, not on every Studio it applies to.
    assert.match(listing.notes["agentPlay: false"], /Play is turned off for agents/);
    assert.equal(entry(locked).agentPlayNote, undefined);
    assert.equal(entry(open).agentPlay, true);
    const compact = JSON.parse(textOf(await call("list_roblox_studios", { compact: true })));
    assert.deepEqual(compact.columns, ["target_studio_id", "name", "placeId", "flags"]);
    assert.match(compact.studios.find((row) => row[0] === locked)[3], /noPlay/);
    const machines = Object.fromEntries((await status()).machines.map((machine) => [machine.name, machine.agentPlay]));
    assert.deepEqual(machines, { locked: false, open: true });
    const catalog = await client.listTools();
    const description = (name) => catalog.tools.find((tool) => tool.name === name).description;
    assert.match(description("wait_for_playtest"), /play_disabled/);
    assert.match(description("start_stop_play"), /play_disabled/);
    assert.match(description("list_roblox_studios"), /notes explains the flags/);

    // --- wait_for_playtest refuses at once and queues nothing.
    const startedAt = Date.now();
    const refused = await wait({ target_studio_id: locked, label: "should not queue", wait_seconds: 20 });
    assert.ok(Date.now() - startedAt < 3000, "refused without waiting");
    assertRefused(refused, locked);
    assert.equal(refused.ticket, undefined);
    assert.equal((await status()).playtests[locked], undefined, "no ticket was queued");

    // --- start_stop_play refuses with the same reason.
    assertRefused(await parsed("start_stop_play", { target_studio_id: locked, is_start: true }), locked);
    // The open machine's Studio is untouched.
    const turn = await wait({ target_studio_id: open, wait_seconds: 0 });
    assert.equal(turn.status, "granted");
    await wait({ target_studio_id: open, ticket: turn.ticket, release: true });

    // --- Play turned off while agents are queued: a long-poll answers now,
    // a held turn and a ticket between polls are dropped, and each agent is
    // told on its next poll.
    await setDisabled([]);
    const holder = await wait({ target_studio_id: locked, label: "holder", wait_seconds: 0 });
    assert.equal(holder.status, "granted");
    const between = await wait({ target_studio_id: locked, label: "between polls", wait_seconds: 0 });
    assert.equal(between.status, "waiting");
    const polling = await wait({ target_studio_id: locked, label: "long-polling", wait_seconds: 0 });
    const longPoll = wait({ target_studio_id: locked, ticket: polling.ticket, wait_seconds: 20 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const switchedAt = Date.now();
    await setDisabled(["locked:start_stop_play"]);
    const woken = await longPoll;
    assert.ok(Date.now() - switchedAt < 3000, "the long-poll answered as soon as Play was turned off");
    assertRefused(woken, locked);
    assert.equal(woken.ticket, polling.ticket);
    assert.match(woken.note, /dropped/);
    assert.equal((await status()).playtests[locked], undefined, "every ticket on the Studio was dropped");
    for (const ticket of [holder.ticket, between.ticket]) {
      const told = await wait({ target_studio_id: locked, ticket, wait_seconds: 0 });
      assertRefused(told, locked);
      assert.equal(told.ticket, ticket);
      assert.match(told.note, /dropped/);
    }
    assert.equal((await status()).playtests[locked], undefined, "polling again did not re-queue anyone");

    // --- Turned back on, the Studio queues normally again.
    await setDisabled([]);
    const back = await wait({ target_studio_id: locked, ticket: holder.ticket, wait_seconds: 0 });
    assert.equal(back.status, "granted", JSON.stringify(back));
    assert.match(back.notes[0], /Play was turned off for agents/);
    assert.equal(JSON.parse(textOf(await call("list_roblox_studios", {}))).studios.find((studio) => studio.target_studio_id === locked).agentPlay, true);
    await wait({ target_studio_id: locked, ticket: back.ticket, release: true });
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
