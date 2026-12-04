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

// The game agents test, a second game, and the user's own machine holding the
// same game as the agents' machines.
const GAME = { placeId: 5000, universeId: 6000, creatorId: 11, creatorType: "User", name: "Shared Game" };
const OTHER = { placeId: 7000, universeId: 8000, creatorId: 11, creatorType: "User", name: "Other Game" };

test("wait_for_playtest without a target picks an eligible Studio with the shortest wait, keeps the ticket's place, and moves it when its Studio goes away", { timeout: 120_000 }, async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-autopick-"));
  const port = await reservePort();
  const mock = (name, studios, extra = {}) => ({
    name, label: `${name} machine`, command: process.execPath, args: [path.join(TEST_DIR, "mock-studio-backend.mjs")], enabled: true,
    env: { MOCK_ONLY_EXTRA: "1", MOCK_EXTRA_STUDIOS: JSON.stringify(studios.map(([id, place]) => ({ id, name: `${name}-${id}`, place }))) },
    ...extra,
  });
  await writeFile(path.join(dataRoot, "config.json"), JSON.stringify({
    port,
    transfer: { tailscale: false }, // a test gateway must never publish to the real tailnet
    backends: [
      mock("home", [["s1", GAME]], { autoPick: false }),
      mock("a", [["s1", GAME], ["s2", GAME]]),
      mock("b", [["s1", GAME], ["s2", OTHER]]),
      mock("locked", [["s1", GAME]]),
    ],
    disabledTools: ["locked:start_stop_play"],
    playtest: { pollMs: 200, waitingTtlMs: 15_000, grantTtlMs: 60_000, waitMs: 20_000, maxWaitMs: 20_000 },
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

  const client = new Client({ name: "playtest-autopick-test", version: "1.0.0" });
  const call = (name, args) => client.callTool({ name, arguments: args }, undefined, { timeout: 60_000 });
  const wait = async (args) => {
    const result = await call("wait_for_playtest", args);
    return { ...JSON.parse(textOf(result)), isError: result.isError };
  };
  const status = async () => JSON.parse(textOf(await call("gateway_status", {})));
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await waitForGateway(baseUrl, child);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));

    // --- The catalog and the listings explain the pick and the opt-out.
    const catalog = await client.listTools();
    const tool = catalog.tools.find((t) => t.name === "wait_for_playtest");
    assert.ok(!(tool.inputSchema.required || []).includes("target_studio_id"), "target_studio_id is optional");
    assert.ok(tool.inputSchema.properties.place_id && tool.inputSchema.properties.universe_id);
    assert.match(tool.description, /Omit target_studio_id/);
    assert.match(tool.description, /autoPick/);
    const listing = JSON.parse(textOf(await call("list_roblox_studios", {})));
    assert.equal(listing.studios.find((s) => s.target_studio_id === "home:s1").autoPick, false);
    assert.equal(listing.studios.find((s) => s.target_studio_id === "a:s1").autoPick, undefined);
    assert.deepEqual(Object.fromEntries((await status()).machines.map((m) => [m.name, m.autoPick])), { home: false, a: true, b: true, locked: true });

    // --- Two games are pickable, so without a place the gateway will not guess.
    const ambiguous = await wait({ label: "no place" });
    assert.equal(ambiguous.isError, true);
    assert.equal(ambiguous.status, "refused");
    assert.equal(ambiguous.reason, "ambiguous_place");
    assert.deepEqual(ambiguous.places.map((p) => p.place_id).sort(), [5000, 7000]);
    assert.ok(!ambiguous.places.flatMap((p) => p.studios).some((id) => id.startsWith("home:") || id.startsWith("locked:")), "excluded Studios are not offered");
    assert.equal((await status()).playtests && Object.keys((await status()).playtests).length, 0, "nothing was queued");

    // --- universe_id narrows to the other game's one Studio.
    const other = await wait({ universe_id: 8000, wait_seconds: 0 });
    assert.equal(other.status, "granted", JSON.stringify(other));
    assert.equal(other.target_studio_id, "b:s2");
    await wait({ ticket: other.ticket, release: true });

    // --- Agents asking for the game spread over idle Studios, never the
    // user's own machine nor one with Play off; the answer names the Studio.
    const first = await wait({ place_id: 5000, label: "first", wait_seconds: 0 });
    assert.equal(first.status, "granted", JSON.stringify(first));
    assert.equal(first.target_studio_id, "a:s1");
    assert.equal(first.picked_by, "gateway");
    assert.match(first.picked.why, /idle in Edit mode with nobody queued/);
    assert.equal(first.picked.place.placeId, 5000);
    assert.match(first.next, /pass target_studio_id 'a:s1' to start_stop_play/);
    const second = await wait({ place_id: 5000, label: "second", wait_seconds: 0 });
    assert.equal(second.target_studio_id, "a:s2");
    assert.equal(second.status, "granted");
    const third = await wait({ place_id: 5000, label: "third", wait_seconds: 0 });
    assert.equal(third.target_studio_id, "b:s1");
    assert.equal(third.status, "granted");
    // Every pickable Studio is taken now: the shortest queue wins.
    const fourth = await wait({ place_id: 5000, label: "fourth", wait_seconds: 0 });
    assert.equal(fourth.status, "waiting", JSON.stringify(fourth));
    assert.equal(fourth.target_studio_id, "a:s1");
    assert.equal(fourth.position, 1);
    assert.match(fourth.picked.why, /1 queued ahead/);

    // --- Polling with just the ticket (or with the Studio it was given) keeps its place.
    const again = await wait({ ticket: fourth.ticket, wait_seconds: 0 });
    assert.equal(again.ticket, fourth.ticket);
    assert.equal(again.target_studio_id, "a:s1");
    assert.equal(again.position, 1);
    const named = await wait({ ticket: fourth.ticket, target_studio_id: "a:s1", wait_seconds: 0 });
    assert.equal(named.ticket, fourth.ticket);
    assert.equal(named.status, "waiting");
    assert.equal(named.picked_by, "gateway");

    // --- The picked Studio closes: the waiting agent is moved to another one.
    await call("mock_close_studio", { target_studio_id: "a:s2", studio: "s1" });
    const moved = await wait({ ticket: fourth.ticket, wait_seconds: 5 });
    assert.notEqual(moved.ticket, fourth.ticket);
    assert.notEqual(moved.target_studio_id, "a:s1");
    assert.ok(["a:s2", "b:s1"].includes(moved.target_studio_id), JSON.stringify(moved));
    assert.match(moved.notes.join(" "), /no longer open/);
    assert.equal(moved.picked_by, "gateway");
    // The agent whose turn was on it is moved too.
    const firstMoved = await wait({ ticket: first.ticket, wait_seconds: 0 });
    assert.notEqual(firstMoved.target_studio_id, "a:s1");
    assert.match(firstMoved.notes.join(" "), /no longer open/);

    // --- Play turned off on a picked Studio: its agent is moved, not refused.
    await fetch(`${baseUrl}/api/tools/enabled`, { method: "POST", headers: { "content-type": "application/json", ...DASHBOARD_HEADERS }, body: JSON.stringify({ disabled: ["locked:start_stop_play", "b:start_stop_play"] }) });
    const third2 = await wait({ ticket: third.ticket, wait_seconds: 0 });
    assert.equal(third2.isError, false, JSON.stringify(third2));
    assert.equal(third2.target_studio_id, "a:s2");
    assert.match(third2.notes.join(" "), /Play was turned off for agents/);

    // --- Nothing fits: a clear refusal that queues nothing and says why.
    const none = await wait({ place_id: 424242, wait_seconds: 0 });
    assert.equal(none.status, "refused");
    assert.equal(none.reason, "no_studio");
    assert.match(none.studios.find((s) => s.target_studio_id === "home:s1").excluded, /autoPick/);
    assert.match(none.studios.find((s) => s.target_studio_id === "locked:s1").excluded, /Play is turned off/);
    assert.equal(none.studios.find((s) => s.target_studio_id === "a:s2").excluded, "holds another place than the one asked for");

    // --- A named Studio works as before, even on a machine kept out of picks.
    const explicit = await wait({ target_studio_id: "home:s1", wait_seconds: 0 });
    assert.equal(explicit.status, "granted");
    assert.equal(explicit.picked_by, undefined);
    assert.match(explicit.next, /^YOUR TURN: 'home:s1'/);
    // A ticket releases with nothing but the ticket.
    const released = await wait({ ticket: explicit.ticket, release: true });
    assert.equal(released.status, "released");
    const home = (await status()).playtests["home:s1"];
    assert.ok(!home || (!home.holder && !home.waiting.length), JSON.stringify(home));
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
