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
        if (status.backends[0]?.state === "connected") return status;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw lastError || new Error("gateway did not become ready");
};

const jsonText = (result) => JSON.parse(result.content.find((item) => item.type === "text").text);

// Test files run in parallel and reservePort() can hand two of them the same
// free port, so verify the gateway we reached is really ours and retry otherwise.
async function startGateway(attempt = 0) {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-upload-test-"));
  const port = await reservePort();
  const relayPort = await reservePort();
  const label = `Upload test machine ${process.pid}-${Date.now()}-${attempt}`;
  await writeFile(path.join(dataRoot, "config.json"), JSON.stringify({
    port,
    transfer: { port: relayPort, tailscale: false, token: "test-token" },
    backends: [{
      name: "test",
      label,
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
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const baseUrl = `http://127.0.0.1:${port}`;
  const status = await waitForGateway(baseUrl, child);
  if (status.backends[0]?.label !== label) {
    child.kill();
    await new Promise((resolve) => child.once("exit", resolve));
    await rm(dataRoot, { recursive: true, force: true });
    if (attempt >= 4) throw new Error("could not start an isolated gateway");
    return startGateway(attempt + 1);
  }
  const client = new Client({ name: "upload-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));
  return {
    client,
    output: () => output,
    async stop() {
      await client.close().catch(() => {});
      child.kill();
      await new Promise((resolve) => child.once("exit", resolve));
      await rm(dataRoot, { recursive: true, force: true });
    },
  };
}

test("upload_animation runs CreateAssetAsync in the target Studio and reports asset ids", { timeout: 30_000 }, async () => {
  const gw = await startGateway();
  const { client } = gw;
  try {
    const tool = (await client.listTools()).tools.find((t) => t.name === "upload_animation");
    assert.ok(tool, "upload_animation must be advertised");
    assert.deepEqual(tool.inputSchema.required, ["target_studio_id"]);
    assert.match(tool.description, /CreateAssetAsync/);

    // Argument validation happens before any Studio call.
    const noTarget = await client.callTool({ name: "upload_animation", arguments: { instance_path: "game.Workspace.Rig.AnimSaves.Walk" } });
    assert.equal(noTarget.isError, true);
    assert.match(noTarget.content[0].text, /target_studio_id/);
    const noPath = await client.callTool({ name: "upload_animation", arguments: { target_studio_id: "test:alpha" } });
    assert.equal(noPath.isError, true);
    assert.match(noPath.content[0].text, /instance_path/);
    const badTarget = await client.callTool({ name: "upload_animation", arguments: { target_studio_id: "nope:zzz", instance_path: "game.Workspace.Rig.AnimSaves.Walk" } });
    assert.equal(badTarget.isError, true);
    const badGroup = await client.callTool({ name: "upload_animation", arguments: { target_studio_id: "test:alpha", instance_path: "game.Workspace.Rig.AnimSaves.Walk", group_id: "my-group" } });
    assert.equal(badGroup.isError, true);
    assert.match(badGroup.content[0].text, /numeric/);
    const nameOnBatch = await client.callTool({ name: "upload_animation", arguments: { target_studio_id: "test:alpha", instance_paths: ["game.Workspace.Rig.AnimSaves.Walk", "game.Workspace.Rig.AnimSaves.Run"], name: "Only one" } });
    assert.equal(nameOnBatch.isError, true);
    assert.match(nameOnBatch.content[0].text, /single/);

    // Single upload under the logged-in user, default name and description.
    const single = jsonText(await client.callTool({ name: "upload_animation", arguments: { target_studio_id: "test:alpha", instance_path: "game.Workspace.Rig.AnimSaves.Walk" } }));
    assert.equal(single.ok, true, JSON.stringify(single));
    assert.equal(single.stage, "uploaded");
    assert.equal(single.target, "test:alpha");
    assert.equal(single.creatorType, "User");
    assert.equal(single.creatorId, null);
    assert.equal(single.total, 1);
    assert.equal(single.uploaded, 1);
    assert.equal(single.failed, 0);
    assert.equal(single.results[0].name, "Walk");
    assert.equal(single.results[0].description, "Uploaded via Studio MCP Gateway");
    assert.equal(single.results[0].assetId, 9000000);
    assert.equal(single.results[0].assetUrl, "rbxassetid://9000000");
    assert.match(single.note, /AnimationId/);

    // Custom name/description and a group owner.
    const grouped = jsonText(await client.callTool({ name: "upload_animation", arguments: { target_studio_id: "test:alpha", instance_path: "game.Workspace.Rig.AnimSaves.Walk", name: "Rig Walk", description: "Walk cycle", group_id: "2000000002" } }));
    assert.equal(grouped.ok, true, JSON.stringify(grouped));
    assert.equal(grouped.creatorType, "Group");
    assert.equal(grouped.creatorId, 2000000002);
    assert.equal(grouped.results[0].name, "Rig Walk");
    assert.equal(grouped.results[0].description, "Walk cycle");
    assert.equal(grouped.results[0].assetUrl, "rbxassetid://9000500");

    // Batch with one moderation failure: partial success is not an MCP error.
    const batchResult = await client.callTool({ name: "upload_animation", arguments: { target_studio_id: "test:alpha", instance_paths: ["game.Workspace.Rig.AnimSaves.Walk", "game.Workspace.Rig.AnimSaves.RejectedName", "game.Workspace.Rig.AnimSaves.Run"] } });
    assert.notEqual(batchResult.isError, true);
    const batch = jsonText(batchResult);
    assert.equal(batch.ok, false);
    assert.equal(batch.total, 3);
    assert.equal(batch.uploaded, 2);
    assert.equal(batch.failed, 1);
    assert.equal(batch.results[1].ok, false);
    assert.match(batch.results[1].error, /ContentModerated/);
    assert.equal(batch.results[2].assetUrl, "rbxassetid://9000002");
    assert.match(batch.note, /failed/);

    // Script-level failures (resolution, wrong class) surface as errors.
    const missing = await client.callTool({ name: "upload_animation", arguments: { target_studio_id: "test:alpha", instance_path: "game.Missing.Walk" } });
    assert.equal(missing.isError, true);
    assert.match(jsonText(missing).error, /no child 'Missing'/);
    const folder = await client.callTool({ name: "upload_animation", arguments: { target_studio_id: "test:alpha", instance_path: "game.Workspace.Rig.AnimSaves" } });
    assert.equal(folder.isError, true);
    assert.match(jsonText(folder).error, /is a Folder, not a KeyframeSequence.*AnimSaves\.Walk/);

    // Every script the gateway sent was one the mock recognised.
    assert.ok(!gw.output().includes("unrecognized script"), gw.output());
  } finally {
    await gw.stop();
  }
});
