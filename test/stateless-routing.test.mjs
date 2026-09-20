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
    env: { ...process.env, STUDIO_GATEWAY_DATA_DIR: dataRoot },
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
    assert.deepEqual(listing.studios.map((studio) => studio.target_studio_id), ["test:alpha", "test:beta"]);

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

test("does not serialize independent calls on a natively stateless backend", { timeout: 20_000 }, async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-stateless-test-"));
  const port = await reservePort();
  await writeFile(path.join(dataRoot, "config.json"), JSON.stringify({
    port,
    backends: [{
      name: "test",
      label: "Stateless test machine",
      command: process.execPath,
      args: [path.join(TEST_DIR, "mock-studio-backend.mjs")],
      env: { MOCK_STATELESS: "1" },
      enabled: true,
    }],
    disabledTools: [],
  }, null, 2));

  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: { ...process.env, STUDIO_GATEWAY_DATA_DIR: dataRoot },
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
