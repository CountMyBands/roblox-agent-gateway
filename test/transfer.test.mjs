import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
// free port, so verify the gateway we reached is really ours (unique label on
// the main port, token accepted on the relay port) and retry otherwise.
// extra(relayPort) -> { backend, transfer }, merged into the test backend and
// transfer config.
async function startGateway(mockEnv, attempt = 0, extra = () => ({})) {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-transfer-test-"));
  const port = await reservePort();
  const relayPort = await reservePort();
  const label = `Test machine ${process.pid}-${Date.now()}-${attempt}`;
  const more = extra(relayPort);
  await writeFile(path.join(dataRoot, "config.json"), JSON.stringify({
    port,
    transfer: { port: relayPort, tailscale: false, token: "test-token", ...more.transfer },
    backends: [{
      name: "test",
      label,
      command: process.execPath,
      args: [path.join(TEST_DIR, "mock-studio-backend.mjs")],
      env: { ...mockEnv },
      enabled: true,
      ...more.backend,
    }],
    disabledTools: [],
  }, null, 2));
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: { ...process.env, STUDIO_GATEWAY_DASHBOARD_TOKEN: dashboardToken(), STUDIO_GATEWAY_DATA_DIR: dataRoot, STUDIO_GATEWAY_SKIP_IMPORT: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const baseUrl = `http://127.0.0.1:${port}`;
  const status = await waitForGateway(baseUrl, child);
  const relayPing = await fetch(`http://127.0.0.1:${relayPort}/transfer/ping`, { headers: { "x-transfer-token": "test-token" } }).then((r) => r.status).catch(() => 0);
  if (status.backends[0]?.label !== label || relayPing !== 200) {
    child.kill();
    await new Promise((resolve) => child.once("exit", resolve));
    await rm(dataRoot, { recursive: true, force: true });
    if (attempt >= 4) throw new Error(`could not start an isolated gateway (label match: ${status.backends[0]?.label === label}, relay ping: ${relayPing})`);
    return startGateway(mockEnv, attempt + 1, extra);
  }
  const client = new Client({ name: "transfer-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));
  return {
    dataRoot, port, relayPort, baseUrl, relayUrl: `http://127.0.0.1:${relayPort}`, status, client,
    output: () => output,
    async stop() {
      await client.close().catch(() => {});
      child.kill();
      await new Promise((resolve) => child.once("exit", resolve));
      await rm(dataRoot, { recursive: true, force: true });
    },
  };
}

test("copy_instance/paste_instance relay opaque payloads over HTTP without exposing them", { timeout: 30_000 }, async () => {
  const gw = await startGateway({});
  const { client, baseUrl, relayUrl } = gw;
  try {
    assert.equal(gw.status.transfer.localUrl, relayUrl);
    assert.equal(gw.status.transfer.tailscale, "disabled");
    assert.equal(gw.status.transfer.machines[0].remote, false);
    assert.equal(gw.status.transfer.machines[0].transferUrl, relayUrl);

    // Token guard on both listeners.
    for (const origin of [baseUrl, relayUrl]) {
      assert.equal((await fetch(`${origin}/transfer/ping`)).status, 401);
      assert.equal((await fetch(`${origin}/transfer/ping`, { headers: { "x-transfer-token": "test-token" } })).status, 200);
    }
    assert.equal((await fetch(`${relayUrl}/mcp`, { method: "POST" })).status, 404, "relay listener must not expose the MCP endpoint");

    // Raw HTTP round trip with binary bytes.
    const payload = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7 + 3) & 0xff));
    const posted = await fetch(`${relayUrl}/transfer?name=raw&source=unit`, { method: "POST", headers: { "x-transfer-token": "test-token", "content-type": "application/octet-stream" }, body: payload });
    assert.equal(posted.status, 201);
    const meta = await posted.json();
    assert.match(meta.key, /^[a-f0-9]{16}$/);
    assert.equal(meta.bytes, payload.length);
    const fetched = await fetch(`${baseUrl}/transfer/${meta.key}`, { headers: { "x-transfer-token": "test-token" } });
    assert.equal(fetched.status, 200);
    assert.deepEqual(Buffer.from(await fetched.arrayBuffer()), payload);
    assert.equal((await fetch(`${baseUrl}/transfer/${meta.key}`, { method: "DELETE", headers: { "x-transfer-token": "test-token" } })).status, 200);
    assert.equal((await fetch(`${baseUrl}/transfer/${meta.key}`, { headers: { "x-transfer-token": "test-token" } })).status, 404);
    assert.equal((await fetch(`${baseUrl}/transfer/../config.json`, { headers: { "x-transfer-token": "test-token" } })).status, 404);

    const tools = (await client.listTools()).tools;
    assert.ok(tools.some((tool) => tool.name === "copy_instance"));
    assert.ok(tools.some((tool) => tool.name === "paste_instance"));

    // Preflight on both sides.
    const sourceCheck = jsonText(await client.callTool({ name: "copy_instance", arguments: { target_studio_id: "test:alpha", check_only: true } }));
    assert.equal(sourceCheck.ok, true, JSON.stringify(sourceCheck));
    assert.equal(sourceCheck.mode, "http");
    assert.equal(sourceCheck.check.httpEnabled, false);
    assert.equal(sourceCheck.check.canToggleHttp, true);
    assert.equal(sourceCheck.check.gatewayReachable, true);
    assert.match(sourceCheck.check.modeReason, /HttpService works/);
    // The machine's relay reach is remembered for the dashboard's pill.
    const relay = (await fetch(`${baseUrl}/api/status`).then((r) => r.json())).backends.find((b) => b.name === "test").relay;
    assert.equal(relay.mode, "http");
    assert.equal(relay.target, "test:alpha");
    assert.ok(relay.checkedAt);
    const destinationCheck = jsonText(await client.callTool({ name: "paste_instance", arguments: { target_studio_id: "test:beta", check_only: true } }));
    assert.equal(destinationCheck.ok, true, JSON.stringify(destinationCheck));
    assert.deepEqual(destinationCheck.pending, []);

    // Copy -> paste (latest, no key).
    const copied = jsonText(await client.callTool({ name: "copy_instance", arguments: { target_studio_id: "test:alpha", instance_paths: ["game.Workspace.House", "game.ReplicatedStorage.Sword"] } }));
    assert.equal(copied.ok, true, JSON.stringify(copied));
    assert.equal(copied.stage, "copied");
    assert.equal(copied.mode, "http");
    assert.match(copied.key, /^[a-f0-9]{16}$/);
    assert.equal(copied.count, 2);
    assert.equal(JSON.stringify(copied).includes("RBXM-PAYLOAD"), false, "payload bytes must never appear in a tool result");
    const gatewayStatus = jsonText(await client.callTool({ name: "gateway_status", arguments: {} }));
    assert.equal(gatewayStatus.transfer.pending, 1);
    const pasted = jsonText(await client.callTool({ name: "paste_instance", arguments: { target_studio_id: "test:beta", destination_parent: "game.ServerStorage" } }));
    assert.equal(pasted.ok, true, JSON.stringify(pasted));
    assert.equal(pasted.key, copied.key);
    assert.equal(pasted.bytes, copied.bytes);
    assert.equal(pasted.parent, "ServerStorage");
    assert.equal(pasted.deletedFromGateway, true);
    assert.equal(JSON.stringify(pasted).includes("RBXM-PAYLOAD"), false);
    assert.equal((await fetch(`${baseUrl}/api/status`).then((r) => r.json())).transfer.pending.length, 0);

    // Copy with label -> paste with keep -> paste again by key -> discard.
    const staged = jsonText(await client.callTool({ name: "copy_instance", arguments: { target_studio_id: "test:alpha", instance_paths: ["game.Workspace.Tree"], label: "tree" } }));
    assert.equal(staged.ok, true, JSON.stringify(staged));
    const pendingList = jsonText(await client.callTool({ name: "paste_instance", arguments: { target_studio_id: "test:beta", check_only: true } })).pending;
    assert.equal(pendingList.length, 1);
    assert.equal(pendingList[0].key, staged.key);
    assert.equal(pendingList[0].name, "tree");
    assert.equal(JSON.stringify(pendingList).includes("RBXM-PAYLOAD"), false);
    const kept = jsonText(await client.callTool({ name: "paste_instance", arguments: { target_studio_id: "test:beta", key: staged.key, keep: true } }));
    assert.equal(kept.ok, true, JSON.stringify(kept));
    assert.equal(kept.kept, true);
    assert.equal(kept.deletedFromGateway, false);
    const again = jsonText(await client.callTool({ name: "paste_instance", arguments: { target_studio_id: "test:beta", key: staged.key } }));
    assert.equal(again.ok, true, JSON.stringify(again));
    assert.equal(again.deletedFromGateway, true);
    const missing = await client.callTool({ name: "paste_instance", arguments: { target_studio_id: "test:beta", key: staged.key } });
    assert.equal(missing.isError, true);
    const empty = await client.callTool({ name: "paste_instance", arguments: { target_studio_id: "test:beta" } });
    assert.equal(empty.isError, true);
    const discardTarget = jsonText(await client.callTool({ name: "copy_instance", arguments: { target_studio_id: "test:alpha", instance_paths: ["game.Workspace.Rock"] } }));
    const discarded = jsonText(await client.callTool({ name: "paste_instance", arguments: { discard: true, key: discardTarget.key } }));
    assert.equal(discarded.deleted, true);

    // Validation.
    assert.equal((await client.callTool({ name: "copy_instance", arguments: { target_studio_id: "test:alpha" } })).isError, true);
    assert.equal((await client.callTool({ name: "copy_instance", arguments: { target_studio_id: "nope:alpha", instance_paths: ["game.Workspace.X"] } })).isError, true);
    assert.equal((await client.callTool({ name: "paste_instance", arguments: {} })).isError, true);

    // Config persisted the relay settings and the token survives.
    const config = JSON.parse(await readFile(path.join(gw.dataRoot, "config.json"), "utf8"));
    assert.equal(config.transfer.token, "test-token");
    assert.equal(config.transfer.port, gw.relayPort);
  } catch (error) {
    error.message += `\nGateway output:\n${gw.output()}`;
    throw error;
  } finally {
    await gw.stop();
  }
});

// The dashboard window's token (lib/dashboard-auth.js) for these gateways;
// a declaration, so startGateway above can use it before this line runs.
function dashboardToken() { return "test-dashboard-token-transfer"; }

test("falls back to base64 chunks through execute_luau when a Studio has no Network capability", { timeout: 30_000 }, async () => {
  // 300 KB of payload forces several 90k-character copy chunks and two 200k
  // paste chunks, so the reassembly paths are really exercised.
  const gw = await startGateway({ MOCK_NO_NETWORK: "1", MOCK_PAYLOAD_BYTES: String(300 * 1024) });
  const { client } = gw;
  try {
    const sourceCheck = jsonText(await client.callTool({ name: "copy_instance", arguments: { target_studio_id: "test:alpha", check_only: true } }));
    assert.equal(sourceCheck.ok, true, JSON.stringify(sourceCheck));
    assert.equal(sourceCheck.mode, "inline");
    assert.equal(sourceCheck.check.networkCapability, false);
    assert.match(sourceCheck.check.modeReason, /no Network capability/);
    // ...and a machine that falls back is flagged, with the reason, and can be re-checked on demand.
    const flagged = (await fetch(`${gw.baseUrl}/api/status`).then((r) => r.json())).backends.find((b) => b.name === "test").relay;
    assert.equal(flagged.mode, "inline");
    assert.match(flagged.reason, /no Network capability/);
    const recheck = await fetch(`${gw.baseUrl}/api/backends/test/relay-check`, { method: "POST", headers: { "x-rag-dashboard": dashboardToken() } }).then(async (r) => ({ status: r.status, body: await r.json() }));
    assert.equal(recheck.status, 200, JSON.stringify(recheck.body));
    assert.equal(recheck.body.relay.mode, "inline");
    assert.equal((await fetch(`${gw.baseUrl}/api/backends/nope/relay-check`, { method: "POST", headers: { "x-rag-dashboard": dashboardToken() } })).status, 404);

    const copied = jsonText(await client.callTool({ name: "copy_instance", arguments: { target_studio_id: "test:alpha", instance_paths: ["game.Workspace.BigModel"], label: "big" } }));
    assert.equal(copied.ok, true, JSON.stringify(copied));
    assert.equal(copied.mode, "inline");
    assert.ok(copied.bytes > 300 * 1024);
    assert.equal(JSON.stringify(copied).includes("RBXM-PAYLOAD"), false);
    assert.equal(JSON.stringify(copied).length < 4000, true, "inline copy result must stay small");

    // The relay copy is byte-identical to what the source "serialized" (the
    // mock builds a deterministic payload from the paths and byte count).
    const stored = await readFile(path.join(gw.dataRoot, "transfers", `${copied.key}.rbxm`));
    assert.equal(stored.length, copied.bytes);
    const expected = Buffer.concat([Buffer.from("RBXM-PAYLOAD:game.Workspace.BigModel:", "latin1"), Buffer.from(Array.from({ length: 300 * 1024 }, (_, i) => (i * 13 + 7) & 0xff))]);
    assert.equal(createHash("sha256").update(stored).digest("hex"), createHash("sha256").update(expected).digest("hex"));

    const pasted = jsonText(await client.callTool({ name: "paste_instance", arguments: { target_studio_id: "test:beta", key: copied.key, destination_parent: "game.ReplicatedStorage" } }));
    assert.equal(pasted.ok, true, JSON.stringify(pasted));
    assert.equal(pasted.mode, "inline");
    assert.equal(pasted.bytes, copied.bytes);
    assert.equal(pasted.parent, "ReplicatedStorage");
    assert.deepEqual(pasted.instances, ["game.Workspace.BigModel"]);
    assert.equal(pasted.deletedFromGateway, true);
    assert.equal(JSON.stringify(pasted).includes("RBXM-PAYLOAD"), false);
    assert.equal("check" in pasted, false, "a successful paste does not repeat the preflight");
    assert.equal((await fetch(`${gw.baseUrl}/api/status`).then((r) => r.json())).transfer.pending.length, 0);
  } catch (error) {
    error.message += `\nGateway output:\n${gw.output()}`;
    throw error;
  } finally {
    await gw.stop();
  }
});

test("each Studio's relay reach is checked on its own, with the cause and fix of a block", { timeout: 30_000 }, async () => {
  // beta's place has not allowed the relay's domain; alpha's has.
  const gw = await startGateway({ MOCK_HTTP_DENIED: "beta" });
  const { baseUrl } = gw;
  const studioRelay = async () => {
    const { studios } = await fetch(`${baseUrl}/api/studios`).then((r) => r.json());
    return Object.fromEntries(studios.map((s) => [s.target_studio_id, s.relay]));
  };
  try {
    // Listing starts the background sweep; wait until both are answered.
    let relay = {};
    for (let i = 0; i < 100 && !(relay["test:alpha"]?.mode && relay["test:beta"]?.mode); i++) {
      relay = await studioRelay();
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(relay["test:alpha"]?.mode, "http", JSON.stringify(relay));
    assert.equal(relay["test:alpha"].fix, undefined);
    assert.equal(relay["test:beta"]?.mode, "inline", JSON.stringify(relay));
    assert.equal(relay["test:beta"].cause, "allowlist");
    assert.match(relay["test:beta"].fix, new RegExp(`Add 127\.0\.0\.1:${gw.relayPort} to this place's HTTP domain allow list`));
    // The device lists the blocked Studios, not one machine-wide verdict.
    const status = await fetch(`${baseUrl}/api/status`).then((r) => r.json());
    assert.deepEqual(status.backends.find((b) => b.name === "test").relay.blocked, ["test:beta"]);
    // An agent's preflight carries the fix too.
    const check = jsonText(await gw.client.callTool({ name: "paste_instance", arguments: { target_studio_id: "test:beta", check_only: true } }));
    assert.equal(check.mode, "inline");
    assert.equal(check.check.cause, "allowlist");
    // Re-check one Studio from its row.
    const recheck = await fetch(`${baseUrl}/api/studios/${encodeURIComponent("test:beta")}/relay-check`, { method: "POST", headers: { "x-rag-dashboard": dashboardToken() } }).then(async (r) => ({ status: r.status, body: await r.json() }));
    assert.equal(recheck.status, 200, JSON.stringify(recheck.body));
    assert.equal(recheck.body.relay.mode, "inline");
    assert.equal(recheck.body.relay.cause, "allowlist");
    assert.equal((await fetch(`${baseUrl}/api/studios/${encodeURIComponent("test:nope")}/relay-check`, { method: "POST", headers: { "x-rag-dashboard": dashboardToken() } })).status, 404);
  } catch (error) {
    error.message += `\nGateway output:\n${gw.output()}`;
    throw error;
  } finally {
    await gw.stop();
  }
});

test("a remote machine reaches the relay at its forwarded 127.0.0.1 first, and falls back to the tailnet address per Studio", { timeout: 30_000 }, async () => {
  // A remote machine whose 127.0.0.1:<relay port> is forwarded here, with
  // "localhost" standing in for the tailnet name. beta's place allows only
  // the tailnet name; gamma's allows neither.
  const gw = await startGateway({ MOCK_HTTP_DENIED: "beta@127.0.0.1,gamma" }, 0, (relayPort) => ({
    backend: { remote: true, relayForward: true },
    transfer: { publicUrl: `http://localhost:${relayPort}` },
  }));
  const { client, baseUrl, relayPort } = gw;
  try {
    const machine = gw.status.transfer.machines[0];
    assert.equal(machine.remote, true);
    assert.deepEqual(machine.relayUrls, [`http://127.0.0.1:${relayPort}`, `http://localhost:${relayPort}`]);

    const alpha = jsonText(await client.callTool({ name: "copy_instance", arguments: { target_studio_id: "test:alpha", check_only: true } }));
    assert.equal(alpha.mode, "http", JSON.stringify(alpha));
    assert.equal(alpha.check.gatewayUrl, `http://127.0.0.1:${relayPort}`);
    assert.equal(alpha.check.triedUrls, undefined);

    const beta = jsonText(await client.callTool({ name: "paste_instance", arguments: { target_studio_id: "test:beta", check_only: true } }));
    assert.equal(beta.mode, "http", JSON.stringify(beta));
    assert.equal(beta.check.gatewayUrl, `http://localhost:${relayPort}`);
    assert.deepEqual(beta.check.triedUrls, [`http://127.0.0.1:${relayPort}`, `http://localhost:${relayPort}`]);

    // Blocked at both: the fix names the address it should allow, the first.
    const gamma = jsonText(await client.callTool({ name: "copy_instance", arguments: { target_studio_id: "test:gamma", check_only: true } }));
    assert.equal(gamma.mode, "inline", JSON.stringify(gamma));
    assert.equal(gamma.check.cause, "allowlist");
    assert.match(gamma.check.fix, new RegExp(`Add 127\.0\.0\.1:${relayPort} `));

    // A copy out of alpha and a paste into beta each use the address their check reached.
    const copied = jsonText(await client.callTool({ name: "copy_instance", arguments: { target_studio_id: "test:alpha", instance_paths: ["game.Workspace.House"] } }));
    assert.equal(copied.ok, true, JSON.stringify(copied));
    assert.equal(copied.mode, "http");
    const pasted = jsonText(await client.callTool({ name: "paste_instance", arguments: { target_studio_id: "test:beta", key: copied.key } }));
    assert.equal(pasted.ok, true, JSON.stringify(pasted));
    assert.equal(pasted.mode, "http");
    const { studios } = await fetch(`${baseUrl}/api/studios`).then((r) => r.json());
    assert.equal(studios.find((s) => s.target_studio_id === "test:beta").relay.url, `http://localhost:${relayPort}`);
  } catch (error) {
    error.message += `
Gateway output:
${gw.output()}`;
    throw error;
  } finally {
    await gw.stop();
  }
});
