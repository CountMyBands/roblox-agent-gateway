import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DASHBOARD_ENV, DASHBOARD_HEADERS } from "./dashboard-token.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createDoorway } from "../lib/doorway.mjs";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(TEST_DIR);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const reservePort = () => new Promise((resolve, reject) => {
  const socket = net.createServer();
  socket.once("error", reject);
  socket.listen(0, "127.0.0.1", () => {
    const { port } = socket.address();
    socket.close((error) => error ? reject(error) : resolve(port));
  });
});

// A stand-in gateway: answers /api/status from `status`, and everything else
// through `handle`, recording each request it actually received.
function fakeGateway(port, { handle, status = () => ({ backends: [] }) } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      if (req.url === "/api/status") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(status())); }
      seen.push({ method: req.method, url: req.url, body });
      if (handle) return handle(req, res, body);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ echoed: body, url: req.url }));
    });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, seen, close: () => new Promise((done) => { server.closeAllConnections?.(); server.close(() => done()); }) })));
}

async function withDoorway(options, run) {
  const listenPort = await reservePort();
  const upstreamPort = await reservePort();
  const lines = [];
  const doorway = createDoorway({
    routes: [{ name: "gateway", listenPort, upstreamPort, gated: true }],
    token: "secret",
    holdMs: 3000,
    warmMs: 1500,
    retryMs: 50,
    orphanExitMs: 0,
    version: "test",
    log: (line) => lines.push(line),
    ...options,
  });
  await doorway.listen();
  try {
    await run({ doorway, origin: `http://127.0.0.1:${listenPort}`, upstreamPort, lines });
  } finally {
    await doorway.stop("test over");
  }
}

const post = (url, body, headers = {}) => fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

test("forwards requests and streams the response through", async () => {
  await withDoorway({}, async ({ origin, upstreamPort }) => {
    const gateway = await fakeGateway(upstreamPort, {
      handle: (_req, res) => {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write("data: one\n\n");
        setTimeout(() => { res.write("data: two\n\n"); res.end(); }, 50);
      },
    });
    try {
      const response = await post(`${origin}/mcp`, { jsonrpc: "2.0", id: 1, method: "ping" });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "text/event-stream");
      assert.equal(await response.text(), "data: one\n\ndata: two\n\n");
      assert.equal(gateway.seen.length, 1);
      assert.equal(gateway.seen[0].body, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }));
    } finally { await gateway.close(); }
  });
});

test("holds a request while the gateway is down and delivers it once it is back", async () => {
  await withDoorway({}, async ({ doorway, origin, upstreamPort, lines }) => {
    const started = Date.now();
    const pending = post(`${origin}/api/thing`, { hello: "world" });
    await sleep(400);
    assert.equal(doorway.state, "down");
    assert.equal(doorway.held, 1, "the request is being held, not refused");
    const gateway = await fakeGateway(upstreamPort);
    try {
      const response = await pending;
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { echoed: JSON.stringify({ hello: "world" }), url: "/api/thing" });
      assert.ok(Date.now() - started >= 400);
      assert.equal(gateway.seen.length, 1, "delivered exactly once");
      assert.ok(lines.some((line) => /unreachable/.test(line)) && lines.some((line) => /back after/.test(line)));
    } finally { await gateway.close(); }
  });
});

test("gives up after the hold window with a JSON-RPC error the agent can read", async () => {
  await withDoorway({ holdMs: 500 }, async ({ origin }) => {
    const response = await post(`${origin}/mcp`, { jsonrpc: "2.0", id: 7, method: "tools/call" });
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.jsonrpc, "2.0");
    assert.equal(body.id, 7);
    assert.match(body.error.message, /did not come back within 1s|did not come back within 0s/);
  });
});

test("never replays a POST the gateway received and then lost; a GET is retried", async () => {
  await withDoorway({}, async ({ origin, upstreamPort }) => {
    let drops = 1;
    const gateway = await fakeGateway(upstreamPort, {
      handle: (req, res) => {
        if (drops > 0) { drops--; req.socket.destroy(); return; }
        res.writeHead(200); res.end("ok");
      },
    });
    try {
      const lost = await post(`${origin}/mcp`, { jsonrpc: "2.0", id: 3, method: "tools/call" });
      assert.equal(lost.status, 502);
      assert.match((await lost.json()).error.message, /may or may not have run/);
      assert.equal(gateway.seen.length, 1, "the POST reached the gateway once and was not sent again");

      drops = 1;
      const read = await fetch(`${origin}/api/status-ish`);
      assert.equal(read.status, 200);
      assert.equal(await read.text(), "ok");
      assert.equal(gateway.seen.filter((entry) => entry.method === "GET").length, 2, "the GET was replayed");
    } finally { await gateway.close(); }
  });
});

test("a draining gateway's refusal is held and retried, not passed on", async () => {
  await withDoorway({}, async ({ origin, upstreamPort }) => {
    let draining = 3;
    const gateway = await fakeGateway(upstreamPort, {
      handle: (_req, res, body) => {
        if (draining > 0) { draining--; res.writeHead(503, { "x-gateway-draining": "1" }); return res.end("{}"); }
        res.writeHead(200); res.end(`done:${body}`);
      },
    });
    try {
      const response = await post(`${origin}/mcp`, { n: 1 });
      assert.equal(response.status, 200);
      assert.equal(await response.text(), 'done:{"n":1}');
      assert.equal(gateway.seen.length, 4);
    } finally { await gateway.close(); }
  });
});

test("after a restart, tool calls wait for machines to reconnect; the dashboard does not", async () => {
  await withDoorway({}, async ({ origin, upstreamPort }) => {
    // First contact counts as a recovery: the gateway has only just started.
    let connecting = true;
    const gateway = await fakeGateway(upstreamPort, {
      status: () => ({ backends: [{ name: "win", enabled: true, state: connecting ? "connecting" : "connected" }, { name: "off", enabled: false, state: "connecting" }] }),
    });
    try {
      assert.equal((await fetch(`${origin}/api/anything`)).status, 200, "the first answer marks the gateway up");
      const started = Date.now();
      const call = post(`${origin}/mcp`, { jsonrpc: "2.0", id: 1, method: "tools/call" });
      const dashboard = await fetch(`${origin}/api/other`);
      assert.equal(dashboard.status, 200, "non-MCP requests are not gated");
      await sleep(300);
      assert.equal(gateway.seen.filter((entry) => entry.url === "/mcp").length, 0, "the tool call waits while a machine is connecting");
      connecting = false;
      assert.equal((await call).status, 200);
      assert.ok(Date.now() - started >= 300);
    } finally { await gateway.close(); }
  });
});

test("a request whose agent gave up while held is never delivered", async () => {
  await withDoorway({}, async ({ origin, upstreamPort }) => {
    const controller = new AbortController();
    const aborted = fetch(`${origin}/api/upload`, { method: "POST", body: "x", signal: controller.signal }).catch(() => null);
    await sleep(200);
    controller.abort();
    await aborted;
    const gateway = await fakeGateway(upstreamPort);
    try {
      // Long enough for several retry rounds had the request still been live.
      await sleep(400);
      assert.equal(gateway.seen.length, 0, "nothing reached the gateway");
    } finally { await gateway.close(); }
  });
});

test("reports itself, and only stops for the token", async () => {
  await withDoorway({}, async ({ doorway, origin }) => {
    const health = await (await fetch(`${origin}/__doorway`)).json();
    assert.equal(health.doorway, true);
    assert.equal(health.version, "test");
    assert.equal(health.routes.length, 1);
    assert.equal((await fetch(`${origin}/__doorway/stop`, { method: "POST" })).status, 401);
    assert.equal((await fetch(`${origin}/__doorway/stop`, { method: "POST", headers: { "x-doorway-token": "wrong" } })).status, 401);
    assert.equal(doorway.state, "unknown", "still running");
  });
});

// ----------------------------------------------------- the real gateway behind it

const waitFor = async (check, timeoutMs, label) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { if (await check()) return; } catch {}
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${label}`);
};

test("a gateway restart behind the doorway: calls in flight finish, calls during the gap are held", { timeout: 60_000 }, async () => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "studio-gateway-doorway-"));
  const [publicPort, gatewayPort, relayPort, relayUpstreamPort] = await Promise.all([reservePort(), reservePort(), reservePort(), reservePort()]);
  await writeFile(path.join(dataRoot, "config.json"), JSON.stringify({
    port: publicPort,
    transfer: { port: relayPort, tailscale: false, publicUrl: `http://127.0.0.1:${relayPort}` },
    backends: [{ name: "test", label: "Test machine", command: process.execPath, args: [path.join(TEST_DIR, "mock-studio-backend.mjs")], enabled: true }],
    disabledTools: [],
  }, null, 2));

  const doorway = createDoorway({
    routes: [
      { name: "gateway", listenPort: publicPort, upstreamPort: gatewayPort, gated: true },
      { name: "relay", listenPort: relayPort, upstreamPort: relayUpstreamPort },
    ],
    token: "t", holdMs: 30_000, warmMs: 10_000, retryMs: 100, orphanExitMs: 0, version: "test", log: () => {},
  });
  await doorway.listen();

  const children = [];
  let output = "";
  const startGateway = () => {
    const child = spawn(process.execPath, [path.join(ROOT, "server.js")], {
      cwd: ROOT,
      env: { ...process.env, ...DASHBOARD_ENV, STUDIO_GATEWAY_DATA_DIR: dataRoot, STUDIO_GATEWAY_SKIP_IMPORT: "1", STUDIO_GATEWAY_LISTEN_PORT: String(gatewayPort), STUDIO_GATEWAY_RELAY_LISTEN_PORT: String(relayUpstreamPort) },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    children.push(child);
    return child;
  };
  const connected = async () => (await (await fetch(`http://127.0.0.1:${gatewayPort}/api/status`)).json()).backends[0]?.state === "connected";

  const client = new Client({ name: "doorway-restart-test", version: "1.0.0" });
  try {
    const first = startGateway();
    await waitFor(connected, 15_000, "the first gateway");
    // Agents only ever know the public port.
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${publicPort}/mcp`)));
    const echo = (marker, delay) => client.callTool({ name: "echo_active", arguments: { target_studio_id: "test:alpha", marker, delay_ms: delay } });
    const textOf = (result) => JSON.parse(result.content.find((item) => item.type === "text").text);
    assert.equal(textOf(await echo("before", 0)).marker, "before");

    // A slow call is in flight when the gateway is told to stop.
    const inFlight = echo("in-flight", 1500);
    await sleep(300);
    const exited = new Promise((resolve) => first.once("exit", resolve));
    await fetch(`http://127.0.0.1:${gatewayPort}/api/quit`, { method: "POST", headers: DASHBOARD_HEADERS });

    // While the old one drains and exits, a new call arrives. Wait until it
    // really turns new work away (a slow machine may not have started yet).
    await waitFor(async () => {
      try { return (await fetch(`http://127.0.0.1:${gatewayPort}/api/status`)).status === 503; } catch { return true; }
    }, 10_000, "the old gateway to start draining");
    const duringGap = echo("during-gap", 0);

    assert.equal(textOf(await inFlight).marker, "in-flight", "the call in flight finished before the old gateway exited");
    await exited;
    assert.equal(doorway.held >= 1, true, "the gap call is being held");

    startGateway();
    assert.equal(textOf(await duringGap).marker, "during-gap", "held across the restart and delivered to the new gateway");
    assert.equal(textOf(await echo("after", 0)).marker, "after");
  } catch (error) {
    error.message += `\n--- gateway output ---\n${output.slice(-3000)}`;
    throw error;
  } finally {
    await client.close().catch(() => {});
    for (const child of children) if (child.exitCode === null) child.kill();
    await doorway.stop("test over");
    await sleep(300);
    await rm(dataRoot, { recursive: true, force: true }).catch(() => {});
  }
});
