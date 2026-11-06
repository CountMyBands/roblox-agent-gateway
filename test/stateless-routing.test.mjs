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

const jsonText = (result) => JSON.parse(result.content.find((item) => item.type === "text").text);

test("routes every Studio-bound call by its explicit target without cross-agent leakage", { timeout: 20_000 }, async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-test-"));
  const port = await reservePort();
  await writeFile(path.join(dataRoot, "config.json"), JSON.stringify({
    port,
    transfer: { tailscale: false }, // a test gateway must never publish to the real tailnet
    backends: [{
      name: "test",
      label: "Test machine",
      command: process.execPath,
      args: [path.join(TEST_DIR, "mock-studio-backend.mjs")],
      enabled: true,
      disabledTools: [],
    }],
    disabledTools: [],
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

  const client = new Client({ name: "stateless-routing-test", version: "1.0.0" });
  try {
    const baseUrl = `http://127.0.0.1:${port}`;
    await waitForGateway(baseUrl, child);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));

    const catalog = await client.listTools();
    const echoTool = catalog.tools.find((tool) => tool.name === "echo_active");
    assert.ok(echoTool, "gateway should expose the backend tool");
    assert.ok(echoTool.inputSchema.required.includes("target_studio_id"));
    assert.equal(echoTool.inputSchema.properties.target_studio_id.type, "string");

    const listing = jsonText(await client.callTool({ name: "list_roblox_studios", arguments: {} }));
    assert.deepEqual(listing.studios.map(({ target_studio_id, name }) => ({ target_studio_id, name })), [
      { target_studio_id: "test:alpha", name: "Alpha" },
      { target_studio_id: "test:beta", name: "Beta" },
      { target_studio_id: "test:gamma", name: "Gamma" },
    ]);
    assert.ok(listing.studios.every((studio) => !("machine" in studio)), "the machine is already the target_studio_id prefix");
    assert.deepEqual(Object.keys(listing), ["machines", "studios"]);
    // The place behind each Studio is read in the background and validated:
    // a published place is cached with its creator, an unpublished one is a
    // recorded problem and never data.
    let places = null;
    for (let attempt = 0; attempt < 60; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const again = jsonText(await client.callTool({ name: "list_roblox_studios", arguments: {} }));
      if (again.studios.every((studio) => studio.place || studio.placeProblem)) { places = again.studios; break; }
    }
    assert.ok(places, "place info should arrive shortly after the first listing");
    const alpha = places.find((studio) => studio.target_studio_id === "test:alpha");
    assert.equal(alpha.place.placeId, 1000);
    assert.equal(alpha.place.universeId, 2000);
    assert.equal(alpha.place.creatorType, "User");
    assert.equal(alpha.place.creatorId, 11);
    const beta = places.find((studio) => studio.target_studio_id === "test:beta");
    assert.equal(beta.place.creatorType, "Group");
    assert.equal(beta.place.creatorId, 2000000002);
    const gamma = places.find((studio) => studio.target_studio_id === "test:gamma");
    assert.equal(gamma.place, null, "an unpublished place must never be cached as data");
    assert.match(gamma.placeProblem, /not published/);
    assert.equal(catalog.tools.some((tool) => tool.name === "set_active_studio"), false);

    // One close tool. close_studio is listed and named in the instructions;
    // close_test_copy is gone from the list but still answers, for test copies only.
    assert.ok(catalog.tools.some((tool) => tool.name === "close_studio"));
    assert.equal(catalog.tools.some((tool) => tool.name === "close_test_copy"), false);
    assert.match(client.getInstructions(), /close it with close_studio when done/);
    assert.doesNotMatch(client.getInstructions(), /close_test_copy/);
    // The mock's Studios were not opened by the gateway: refused before anything is asked.
    const notOurs = await client.callTool({ name: "close_studio", arguments: { target_studio_id: "test:alpha" } });
    assert.equal(notOurs.isError, true);
    assert.equal(jsonText(notOurs).reason, "not_opened_by_gateway");
    // With user_studio, the gateway asks the Studio about unsaved edits; the
    // mock cannot answer that script, so it counts as possibly unsaved.
    const unknown = jsonText(await client.callTool({ name: "close_studio", arguments: { target_studio_id: "test:alpha", user_studio: true } }));
    assert.equal(unknown.reason, "unsaved_changes");
    assert.equal(unknown.unsaved_work, "unknown");
    const alias = jsonText(await client.callTool({ name: "close_test_copy", arguments: { target_studio_id: "test:alpha" } }));
    assert.equal(alias.reason, "not_a_test_copy");

    const missingTarget = await client.callTool({ name: "echo_active", arguments: { marker: "missing" } });
    assert.equal(missingTarget.isError, true);
    assert.match(missingTarget.content[0].text, /target_studio_id/);

    const [alphaResult, betaResult] = await Promise.all([
      client.callTool({
        name: "echo_active",
        arguments: { target_studio_id: "test:alpha", marker: "agent-a", delay_ms: 150 },
      }),
      client.callTool({
        name: "echo_active",
        arguments: { target_studio_id: "test:beta", marker: "agent-b", delay_ms: 0 },
      }),
    ]);

    assert.deepEqual(jsonText(alphaResult), { activeStudio: "alpha", marker: "agent-a", receivedTargetArgument: false });
    assert.deepEqual(jsonText(betaResult), { activeStudio: "beta", marker: "agent-b", receivedTargetArgument: false });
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

test("does not serialize independent calls on the same machine", { timeout: 20_000 }, async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-concurrency-test-"));
  const port = await reservePort();
  await writeFile(path.join(dataRoot, "config.json"), JSON.stringify({
    port,
    transfer: { tailscale: false }, // a test gateway must never publish to the real tailnet
    backends: [{
      name: "test",
      label: "Test machine",
      command: process.execPath,
      args: [path.join(TEST_DIR, "mock-studio-backend.mjs")],
      enabled: true,
    }],
    disabledTools: [],
  }, null, 2));

  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: { ...process.env, STUDIO_GATEWAY_DATA_DIR: dataRoot, STUDIO_GATEWAY_SKIP_IMPORT: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const client = new Client({ name: "stateless-concurrency-test", version: "1.0.0" });
  try {
    const baseUrl = `http://127.0.0.1:${port}`;
    await waitForGateway(baseUrl, child);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));
    const started = Date.now();
    const [alpha, beta] = await Promise.all([
      client.callTool({ name: "echo_active", arguments: { target_studio_id: "test:alpha", marker: "a", delay_ms: 500 } }),
      client.callTool({ name: "echo_active", arguments: { target_studio_id: "test:beta", marker: "b", delay_ms: 500 } }),
    ]);
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 900, `calls should overlap instead of serializing (elapsed ${elapsed}ms)`);
    assert.deepEqual(jsonText(alpha), { activeStudio: "alpha", marker: "a", receivedTargetArgument: false });
    assert.deepEqual(jsonText(beta), { activeStudio: "beta", marker: "b", receivedTargetArgument: false });
  } finally {
    await client.close().catch(() => {});
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once("exit", resolve));
    }
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test("a missing datamodel is advised as a transition only while Studio is actually mid-transition", { timeout: 20_000 }, async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-play-test-"));
  const port = await reservePort();
  await writeFile(path.join(dataRoot, "config.json"), JSON.stringify({
    port,
    transfer: { tailscale: false }, // a test gateway must never publish to the real tailnet
    backends: [{ name: "test", label: "Test machine", command: process.execPath, args: [path.join(TEST_DIR, "mock-studio-backend.mjs")], enabled: true }],
    disabledTools: [],
  }, null, 2));
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: { ...process.env, STUDIO_GATEWAY_DATA_DIR: dataRoot, STUDIO_GATEWAY_SKIP_IMPORT: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const client = new Client({ name: "stateless-play-test", version: "1.0.0" });
  const hint = (result) => result.content.map((item) => item.text).join("\n");
  const luau = (target, datamodel) => client.callTool({ name: "execute_luau", arguments: { target_studio_id: target, datamodel_type: datamodel, code: "return 1" } });
  const setState = (target, mode, available) => client.callTool({ name: "mock_set_state", arguments: { target_studio_id: target, mode, available } });
  try {
    const baseUrl = `http://127.0.0.1:${port}`;
    await waitForGateway(baseUrl, child);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));

    // Someone is playtesting: Edit will not come back by waiting.
    await setState("test:alpha", "Play", ["Client", "Server"]);
    const playing = await luau("test:alpha", "Edit");
    assert.equal(playing.isError, true);
    assert.match(hint(playing), /PLAYTEST RUNNING/);
    assert.match(hint(playing), /no Edit datamodel/);
    assert.doesNotMatch(hint(playing), /TRANSIENT/);

    // Nobody is playtesting: asking for Server is a wrong datamodel, not a wait.
    const editing = await luau("test:beta", "Server");
    assert.match(hint(editing), /EDIT MODE/);
    assert.doesNotMatch(hint(editing), /TRANSIENT/);

    // Play mode still coming up (Server before Client): that one IS a transition.
    await setState("test:gamma", "Play", ["Server"]);
    const starting = await luau("test:gamma", "Client");
    assert.match(hint(starting), /TRANSIENT: Studio is mid play-mode transition/);
  } finally {
    await client.close().catch(() => {});
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once("exit", resolve));
    }
    await rm(dataRoot, { recursive: true, force: true });
  }
});
