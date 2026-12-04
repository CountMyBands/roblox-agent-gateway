import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { clientVersionOf, createDevices, lanAddress } from "../lib/devices.js";
import { DASHBOARD_ENV, DASHBOARD_HEADERS } from "./dashboard-token.mjs";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(TEST_DIR);
const CLIENT = path.join(ROOT, "client", "rag-client.mjs");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, timeoutMs = 10000, what = "condition") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const reservePort = () => new Promise((resolve, reject) => {
  const socket = net.createServer();
  socket.once("error", reject);
  socket.listen(0, "127.0.0.1", () => {
    const { port } = socket.address();
    socket.close((error) => error ? reject(error) : resolve(port));
  });
});

function hubFor(dataRoot, machines, extra = {}) {
  return createDevices({
    dataRoot,
    clientFile: CLIENT,
    machines: () => machines,
    port: 0,
    clientHome: path.join(dataRoot, "client-home"),
    nodeCommand: process.execPath,
    hub: { name: "test hub", version: "0" },
    config: { restartMinMs: 100, heartbeatMs: 1000, allowLan: false },
    ...extra,
  });
}

test("the hub runs the local client, pairs it and calls its methods", { timeout: 20_000 }, async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "rag-devices-local-"));
  const devices = hubFor(dataRoot, [{ name: "win", label: "This PC", remote: false, os: "windows" }]);
  try {
    await devices.start();
    const device = await until(() => devices.describe("win").state === "connected" && devices.describe("win"), 10000, "the local client");
    assert.equal(device.route, "local");
    assert.equal(device.client.version, clientVersionOf(await readFile(CLIENT, "utf8")));
    assert.deepEqual(device.capabilities.sort(), ["info", "ping"]);
    assert.equal(device.routes.find((route) => route.kind === "local").inUse, true);

    const info = await devices.call("win", "info");
    assert.equal(info.hostname, os.hostname());
    assert.equal(typeof info.memory.totalBytes, "number");
    assert.equal((await devices.call("win", "ping")).pong, true);
    await assert.rejects(devices.call("win", "nope"), /has no 'nope'/);
    await assert.rejects(devices.call("ghost", "ping"), /no device named 'ghost'/);

    // Paired: the client holds a token, the hub only its hash.
    const saved = JSON.parse(await readFile(path.join(dataRoot, "client-home", "client.json"), "utf8"));
    const state = JSON.parse(await readFile(path.join(dataRoot, "devices.json"), "utf8"));
    assert.equal(saved.device, "win");
    assert.ok(saved.token.length > 20);
    assert.equal(state.devices.win.tokens.length, 1);
    assert.match(state.devices.win.tokens[0].hash, /^[0-9a-f]{64}$/);
    assert.equal(state.devices.win.tokens[0].label, "local client");
    assert.ok(!JSON.stringify(state).includes(saved.token));

    // The agent tool reports it.
    const listed = (await devices.handleTool("list_devices")).structuredContent;
    assert.equal(listed.devices[0].state, "connected");
    assert.equal(listed.devices[0].info.hostname, os.hostname());

    // A client that dies is started again.
    const before = devices.describe("win").connectedAt;
    await devices.reconnect("win");
    await until(() => devices.describe("win").state === "connected" && devices.describe("win").connectedAt !== before, 10000, "the reconnect");
  } finally {
    await devices.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test("a paired client dials in over WebSocket with its token; a bad token is refused", { timeout: 30_000 }, async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "rag-devices-ws-"));
  const port = await reservePort();
  const devices = hubFor(dataRoot, [{ name: "win", remote: false, os: "windows" }], { port });
  let runner = null;
  try {
    await devices.start();
    await until(() => devices.describe("win").state === "connected", 10000, "the local client");
    const url = `ws://127.0.0.1:${port}/devices`;
    devices.addRoute("win", url);
    const configPath = path.join(dataRoot, "client-home", "client.json");
    await until(async () => JSON.parse(await readFile(configPath, "utf8")).routes?.some((route) => route.url === url), 5000, "the routes to reach the client");
    // This PC's own client keeps its token in a plain file any program here
    // can read, so that token does not open the dashboard on the device port.
    const localToken = JSON.parse(await readFile(configPath, "utf8")).token;
    assert.ok(localToken);
    for (const headers of [{ authorization: `Bearer ${localToken}` }, { cookie: `rag_token=${localToken}` }]) {
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/assets/requests/1/approve`, { method: "POST", headers })).status, 403);
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/status`, { headers })).status, 403);
    }
    assert.equal(devices.describe("win").canApprove, false, "this PC is not a device that approves; its own window does");
    assert.throws(() => devices.setCanApprove("win", true), /this PC/);

    // The client on its own takes over from the local route.
    runner = spawn(process.execPath, [CLIENT, "run"], { env: { ...process.env, RAG_CLIENT_HOME: path.join(dataRoot, "client-home") }, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let runnerLog = "";
    runner.stderr.on("data", (chunk) => { runnerLog += chunk; });
    const device = await until(() => devices.describe("win").route === "manual" && devices.describe("win"), 10000, `the WebSocket route (${runnerLog})`);
    assert.equal(device.routes.find((route) => route.kind === "manual").inUse, true);
    assert.equal((await devices.call("win", "ping")).pong, true);

    // When it goes away, the hub runs the local client again.
    runner.kill();
    await until(() => devices.describe("win").route === "local", 10000, "the local route again");

    // A wrong token gets a reject.
    const socket = new WebSocket(url);
    await new Promise((resolve) => socket.once("open", resolve));
    socket.send(JSON.stringify({ type: "hello", protocol: 1, device: "win", token: "not-the-token", route: "manual", capabilities: [] }));
    const reply = JSON.parse(String(await new Promise((resolve) => socket.once("message", resolve))));
    assert.equal(reply.type, "reject");
    assert.match(reply.reason, /token is not valid/);
    assert.equal(devices.describe("win").route, "local");
  } finally {
    runner?.kill();
    await devices.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test("a paired device app sees the dashboard with its token and connects its client", { timeout: 30_000 }, async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "rag-devices-app-"));
  const appHome = await mkdtemp(path.join(os.tmpdir(), "rag-devices-apphome-"));
  const port = await reservePort();
  const devices = hubFor(dataRoot, [{ name: "win", remote: false, os: "windows" }, { name: "agent", label: "MacBook", remote: true, os: "mac" }], { port, autoStart: false });
  devices.setHttpHandler((req, res) => res.end(JSON.stringify({ device: req.ragDevice, path: req.url })));
  let app = null;
  try {
    await devices.start();
    assert.equal(devices.describe("agent").state, "not_installed");
    // Nothing reaches the hub yet, so there is nothing to pair with.
    assert.throws(() => devices.pair("agent"), /cannot reach this hub/);
    assert.throws(() => devices.pair("win"), /is this PC/);
    devices.addRoute("agent", `ws://127.0.0.1:${port}`);
    const paired = devices.pair("agent");
    assert.deepEqual(paired.routes, [{ kind: "manual", url: `ws://127.0.0.1:${port}/devices` }]);
    assert.equal(devices.describe("agent").state, "disconnected");
    // A newly paired device only looks until the hub's window lets it approve.
    assert.equal(devices.describe("agent").canApprove, false);
    assert.equal(devices.canApprove("agent"), false);
    assert.equal(devices.setCanApprove("agent", true).canApprove, true);
    assert.throws(() => devices.setCanApprove("agent", "yes"), /allow: true or false/);

    // The dashboard on the device port needs the token.
    const base = `http://127.0.0.1:${port}`;
    assert.equal((await fetch(`${base}/`)).status, 401);
    assert.equal((await fetch(`${base}/`, { headers: { authorization: "Bearer nope" } })).status, 401);
    assert.deepEqual(await (await fetch(`${base}/api/status`, { headers: { authorization: `Bearer ${paired.token}` } })).json(), { device: "agent", path: "/api/status" });
    assert.equal((await (await fetch(`${base}/`, { headers: { cookie: `rag_token=${paired.token}` } })).json()).device, "agent");

    // The app's client, in-process as the desktop app runs it.
    await writeFile(path.join(appHome, "client.json"), JSON.stringify({ device: "agent", token: paired.token, routes: paired.routes.map((route) => ({ ...route, pinned: true })) }));
    const { startDevice } = await import(`${new URL(`file:///${CLIENT.replace(/\\/g, "/")}`).href}?app`);
    const states = [];
    // The app adds its own methods: update is the Updates page's Update now.
    let updateAsked = 0;
    const methods = { update: async () => { updateAsked++; return { version: "9.9.9", checking: true }; } };
    app = startDevice({ configDir: appHome, app: "9.9.9", logger: () => {}, onState: (next) => states.push(next.state), methods });
    const device = await until(() => devices.describe("agent").state === "connected" && devices.describe("agent"), 10000, "the app's client");
    assert.equal(device.route, "manual");
    assert.equal(device.app, "9.9.9");
    assert.ok(device.capabilities.includes("update"), "the app's methods are advertised");
    assert.equal((await devices.call("agent", "info")).app, "9.9.9");
    assert.deepEqual(await devices.call("agent", "update"), { version: "9.9.9", checking: true });
    assert.equal(updateAsked, 1);
    assert.ok(states.includes("connected"));

    // A new pairing file is a token sitting on disk: it starts view only.
    assert.equal(devices.describe("agent").canApprove, true);
    const again = devices.pair("agent");
    assert.notEqual(again.token, paired.token);
    assert.equal(devices.describe("agent").canApprove, false, "pairing again turns approvals off");

    // Unpaired, the app is refused everywhere, and paired again it starts over.
    devices.unpair("agent");
    assert.equal(devices.describe("agent").canApprove, false);
    await until(() => devices.describe("agent").state === "not_installed", 5000, "the unpair");
    assert.equal((await fetch(`${base}/`, { headers: { authorization: `Bearer ${paired.token}` } })).status, 401);
    await until(() => states.includes("rejected"), 10000, "the client to be refused");
  } finally {
    app?.stop();
    await devices.shutdown();
    await rm(dataRoot, { recursive: true, force: true });
    await rm(appHome, { recursive: true, force: true });
  }
});

test("devices paired before the approval switch keep approving; unpaired ones do not", async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "rag-devices-migrate-"));
  try {
    await writeFile(path.join(dataRoot, "devices.json"), JSON.stringify({ allowLan: false, devices: {
      agent: { enabled: true, manualRoutes: [], tokens: [{ hash: "0".repeat(64), label: "app", at: "2026-11-01T00:00:00.000Z" }], pairedAt: "2026-11-01T00:00:00.000Z" },
      spare: { enabled: true, manualRoutes: [], tokens: [] },
    } }));
    const machines = [{ name: "win", remote: false, os: "windows" }, { name: "agent", remote: true, os: "mac" }, { name: "spare", remote: true, os: "windows" }, { name: "fresh", remote: true, os: "windows" }];
    const devices = hubFor(dataRoot, machines, { autoStart: false });
    assert.equal(devices.describe("agent").canApprove, true, "the Mac keeps approving, as it did");
    assert.equal(devices.describe("spare").canApprove, false);
    assert.equal(devices.describe("fresh").canApprove, false, "a new device starts view only");
    const saved = JSON.parse(await readFile(path.join(dataRoot, "devices.json"), "utf8"));
    assert.equal(saved.devices.agent.canApprove, true, "written down once");
    assert.equal(saved.devices.spare.canApprove, false);
    await devices.shutdown();
  } finally {
    await rm(dataRoot, { recursive: true, force: true });
  }
});

test("helpers: LAN address, client version", () => {
  assert.equal(lanAddress({
    "vEthernet (WSL)": [{ family: "IPv4", address: "172.20.0.1", internal: false }],
    Tailscale: [{ family: "IPv4", address: "100.101.102.103", internal: false }],
    Ethernet: [{ family: "IPv4", address: "192.168.1.20", internal: false }],
    "Loopback Pseudo-Interface 1": [{ family: "IPv4", address: "127.0.0.1", internal: true }],
  }), "192.168.1.20");
  assert.equal(lanAddress({ Tailscale: [{ family: "IPv4", address: "100.1.2.3", internal: false }] }), null);
  assert.equal(clientVersionOf('const CLIENT_VERSION = "1.2.3";'), "1.2.3");
});

test("a throwaway gateway serves /api/devices and list_devices", { timeout: 30_000 }, async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "rag-devices-gateway-"));
  const port = await reservePort();
  await writeFile(path.join(dataRoot, "config.json"), JSON.stringify({
    port,
    transfer: { tailscale: false },
    backends: [{ name: "win", label: "Mock", command: process.execPath, args: [path.join(TEST_DIR, "mock-studio-backend.mjs")], enabled: true }],
  }, null, 2));
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
    cwd: ROOT,
    env: { ...process.env, ...DASHBOARD_ENV, STUDIO_GATEWAY_DATA_DIR: dataRoot, STUDIO_GATEWAY_SKIP_IMPORT: "1", STUDIO_GATEWAY_DEVICES: "1", STUDIO_GATEWAY_NO_ROJO: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  try {
    const base = `http://127.0.0.1:${port}`;
    const body = await until(async () => {
      if (child.exitCode !== null) throw new Error(`gateway exited: ${output}`);
      try {
        const response = await fetch(`${base}/api/devices`);
        const json = await response.json();
        return json.devices?.[0]?.state === "connected" && json;
      } catch { return null; }
    }, 20000, "the gateway's local device");
    assert.equal(body.devices[0].name, "win");
    assert.equal(body.tailscale.state, "disabled");
    assert.ok(body.listening.local);

    // A change through the dashboard API needs the window's token.
    assert.equal((await fetch(`${base}/api/devices/win/ping`, { method: "POST" })).status, 403);
    assert.equal((await fetch(`${base}/api/devices/agent/pair`, { method: "POST" })).status, 403, "no program mints a device token");
    const ping = await (await fetch(`${base}/api/devices/win/ping`, { method: "POST", headers: DASHBOARD_HEADERS })).json();
    assert.equal(ping.result.pong, true);

    const mcp = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_devices", arguments: {} } }),
    });
    const text = await mcp.text();
    assert.match(text, /\\"state\\":\\"connected\\"/);

    // Other sites and DNS-rebinding pages are refused on this PC's port.
    assert.equal((await fetch(`${base}/api/devices/win/ping`, { method: "POST", headers: { ...DASHBOARD_HEADERS, origin: "https://evil.example" } })).status, 403);
    const rebound = await new Promise((resolve, reject) => {
      http.get({ host: "127.0.0.1", port, path: "/api/status", headers: { host: `evil.example:${port}` } }, (res) => { res.resume(); resolve(res.statusCode); }).on("error", reject);
    });
    assert.equal(rebound, 403);
  } finally {
    child.kill();
    await new Promise((resolve) => child.once("exit", resolve));
    await rm(dataRoot, { recursive: true, force: true });
  }
});
