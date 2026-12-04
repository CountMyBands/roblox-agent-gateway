import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DASHBOARD_ENV, DASHBOARD_HEADERS } from "./dashboard-token.mjs";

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

// As the dashboard window sends it, token and all.
async function request(baseUrl, route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, { ...options, headers: { ...options.headers, ...DASHBOARD_HEADERS } });
  const body = await response.json();
  return { response, body };
}

async function waitForState(baseUrl, name, expected, child) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`gateway exited with code ${child.exitCode}`);
    try {
      const { response, body } = await request(baseUrl, "/api/status");
      if (response.ok && body.backends.find((backend) => backend.name === name)?.state === expected) return body;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`machine '${name}' did not reach '${expected}'`);
}

test("adds machines and safely renames their configuration, cache, and tool rules", { timeout: 20_000 }, async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-management-test-"));
  const port = await reservePort();
  const mockArgs = [path.join(TEST_DIR, "mock-studio-backend.mjs")];
  await writeFile(path.join(dataRoot, "config.json"), JSON.stringify({
    port,
    transfer: { tailscale: false }, // a test gateway must never publish to the real tailnet
    backends: [{
      name: "personal",
      label: "Personal device",
      command: process.execPath,
      args: mockArgs,
      enabled: true,
    }],
    disabledTools: ["personal:echo_active"],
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

  try {
    const baseUrl = `http://127.0.0.1:${port}`;
    await waitForState(baseUrl, "personal", "connected", child);
    await access(path.join(dataRoot, "cache", "personal.tools.json"));

    const added = await request(baseUrl, "/api/backends", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "new-machine",
        label: "New machine",
        command: process.execPath,
        args: mockArgs,
        env: { TEST_SETTING: "works" },
      }),
    });
    assert.equal(added.response.status, 200);
    assert.equal(added.body.backend.name, "new-machine");
    const addedStatus = await waitForState(baseUrl, "new-machine", "connected", child);
    const addedMachine = addedStatus.backends.find((backend) => backend.name === "new-machine");
    assert.equal(Object.hasOwn(addedMachine, "onDemand"), false);
    assert.equal(Object.hasOwn(addedMachine, "idleMinutes"), false);
    assert.deepEqual(addedMachine.env, { TEST_SETTING: "works" });

    const renamed = await request(baseUrl, "/api/backends/personal", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "agent",
        label: "Agent",
        command: process.execPath,
        args: mockArgs,
        env: { ROLE: "agent" },
        enabled: true,
      }),
    });
    assert.equal(renamed.response.status, 200);
    assert.equal(renamed.body.oldName, "personal");
    assert.equal(renamed.body.backend.name, "agent");

    const renamedStatus = await waitForState(baseUrl, "agent", "connected", child);
    assert.equal(renamedStatus.backends.some((backend) => backend.name === "personal"), false);
    await access(path.join(dataRoot, "cache", "agent.tools.json"));
    await assert.rejects(access(path.join(dataRoot, "cache", "personal.tools.json")));

    const persisted = JSON.parse(await readFile(path.join(dataRoot, "config.json"), "utf8"));
    assert.deepEqual(persisted.backends.map((backend) => backend.name), ["agent", "new-machine"]);
    assert.ok(persisted.disabledTools.includes("agent:echo_active"));
    assert.equal(persisted.disabledTools.includes("personal:echo_active"), false);

    const duplicate = await request(baseUrl, "/api/backends/agent", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...renamed.body.backend, name: "new-machine" }),
    });
    assert.equal(duplicate.response.status, 409);
  } catch (error) {
    error.message += `\nGateway output:\n${output}`;
    throw error;
  } finally {
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once("exit", resolve));
    }
    await rm(dataRoot, { recursive: true, force: true });
  }
});
