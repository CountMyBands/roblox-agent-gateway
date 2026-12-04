import assert from "node:assert/strict";
import test from "node:test";

import { createRequestGuard, deviceRequestProblem, guardRequests, isLoopbackHost, localRequestProblem, needsDashboard } from "../lib/request-guard.js";

const local = (method, headers) => localRequestProblem({ method, headers });
const device = (method, path, auth = "bearer", canApprove = true) => deviceRequestProblem({ method, path, auth, canApprove });
const TOKEN = "the-window-token";
const dashboard = (headers) => headers["x-rag-dashboard"] === TOKEN;
const fromPc = (method, path, headers = {}) => localRequestProblem({ method, path, headers: { host: "127.0.0.1:4747", ...headers }, dashboard });

test("the dashboard answers only to loopback host names", () => {
  for (const host of ["127.0.0.1:4747", "localhost:4747", "LOCALHOST", "[::1]:4747", "127.0.0.1"]) assert.ok(isLoopbackHost(host), host);
  for (const host of ["evil.example:4747", "127.0.0.1.evil.example", "hub.tail0000.ts.net:4760", "", undefined]) assert.ok(!isLoopbackHost(host), String(host));
  assert.equal(local("GET", { host: "127.0.0.1:4747" }), null);
  assert.match(local("GET", { host: "evil.example:4747" }), /127\.0\.0\.1/, "a rebound name is refused, even to read");
});

test("without a dashboard check (the Rojo plugin's port), changes come from this PC's pages or from programs that send no Origin", () => {
  const host = "127.0.0.1:4747";
  assert.equal(local("POST", { host }), null, "the Rojo plugin sends no Origin");
  assert.equal(local("POST", { host, origin: "http://127.0.0.1:4747" }), null);
  assert.equal(local("DELETE", { host, origin: "http://localhost:5000" }), null, "another loopback port is still this PC");
  assert.ok(local("POST", { host, origin: "https://evil.example" }));
  assert.ok(local("POST", { host, origin: "null" }), "sandboxed pages send Origin: null");
  assert.equal(local("GET", { host, origin: "https://evil.example" }), null, "reads are left to CORS, which sends nothing back");
});

test("on the dashboard's port, approving, reading a secret and every other change need the window's token", () => {
  const windowOnly = [
    ["POST", "/api/assets/requests/3/approve"],
    ["POST", "/api/assets/requests/3/deny"],
    ["GET", "/api/assets/accounts/a1/keys/k1/reveal"],
    ["GET", "/api/assets/accounts/a1/cookie/reveal"],
    ["GET", "/API/Assets/accounts/a1/cookie/REVEAL/"],
    ["GET", "//api//assets/accounts/a1/cookie/reveal?x=1"],
    ["POST", "/api/assets/accounts"],
    ["DELETE", "/api/assets/accounts/a1"],
    ["POST", "/api/assets/config"],
    ["POST", "/api/backends/win/restart"],
    ["POST", "/api/backends/restart-all"],
    ["POST", "/api/tools/enabled"],
    ["POST", "/api/devices/agent/pair"],
    ["POST", "/api/devices/agent/approvals"],
    ["POST", "/api/devices/settings"],
    ["POST", "/api/rojo/projects"],
    ["POST", "/api/updates/check"],
    ["POST", "/api/quit"],
    ["PUT", "/api/backends/win"],
    ["PATCH", "/api/anything-new"],
    ["POST", "//api/assets/requests/3/approve"],
    ["POST", "/somewhere-else"],
  ];
  for (const [method, path] of windowOnly) {
    assert.equal(needsDashboard({ method, path }), true, `${method} ${path}`);
    // No Origin, the way an agent's own HTTP client calls: refused.
    assert.match(fromPc(method, path) || "", /only the Roblox Agent Gateway window/, `${method} ${path} with no Origin`);
    assert.match(fromPc(method, path, { "x-rag-dashboard": "guess" }) || "", /window/, `${method} ${path} with a wrong token`);
    assert.equal(fromPc(method, path, { "x-rag-dashboard": TOKEN }), null, `${method} ${path} from the window`);
    assert.equal(fromPc(method, path, { "x-rag-dashboard": TOKEN, origin: "http://127.0.0.1:4747" }), null);
    if (method !== "GET") assert.match(fromPc(method, path, { "x-rag-dashboard": TOKEN, origin: "https://evil.example" }) || "", /dashboard itself/, "another site is refused even so");
  }
  // What programs (agents) still do: MCP, the relay, and reading what the dashboard shows.
  for (const [method, path] of [["POST", "/mcp"], ["DELETE", "/mcp"], ["POST", "/transfer?name=x"], ["DELETE", "/transfer/abc"], ["GET", "/api/status"], ["GET", "/api/assets/state"], ["GET", "/api/assets/accounts"], ["GET", "/"], ["OPTIONS", "/api/assets/requests/3/approve"]]) {
    assert.equal(needsDashboard({ method, path }), false, `${method} ${path}`);
    assert.equal(fromPc(method, path), null, `${method} ${path}`);
  }
  assert.equal(needsDashboard({ method: "POST", path: "/mcpx" }), true, "only the MCP route itself");
});

test("addresses Express would read differently from the guard are refused before routing", () => {
  const guard = createRequestGuard({ dashboard });
  const run = (req) => {
    let status = null, passed = false;
    const res = { status(code) { status = code; return this; }, json() { return this; } };
    guard({ headers: { host: "127.0.0.1:4747" }, ...req }, res, () => { passed = true; });
    return { status, passed };
  };
  for (const url of ["/api/assets/accounts/a/cookie/reveal#", "/api/assets/accounts/a/keys/k/reveal#x", "/api\\assets\\accounts\\a\\cookie\\reveal", "/api/assets/requests/1/approve#", "/api/x y", "/api/\t/reveal", "/api/café"]) {
    for (const method of ["GET", "POST"]) assert.equal(run({ method, originalUrl: url }).status, 403, `${method} ${JSON.stringify(url)}`);
    // The window's token does not make them valid, and neither does a device's.
    assert.equal(run({ method: "GET", originalUrl: url, headers: { host: "127.0.0.1:4747", "x-rag-dashboard": TOKEN } }).status, 403);
    assert.equal(run({ method: "GET", originalUrl: url, headers: { host: "hub.tail0000.ts.net:4760" }, ragDevice: "agent", ragAuth: "bearer", ragCanApprove: true }).status, 403);
  }
  assert.equal(run({ method: "GET", originalUrl: "/api/status?q=a%20b%23c" }).passed, true, "encoded characters are fine");
  assert.equal(run({ method: "GET", originalUrl: "/fonts/Inter.woff2" }).passed, true);
});

test("secrets and the commands the hub runs stay with the hub PC", () => {
  const refused = [
    ["GET", "/api/assets/accounts/a1/keys/k1/reveal"],
    ["GET", "/api/assets/accounts/a1/cookie/reveal"],
    ["GET", "/API/Assets/accounts/a1/cookie/reveal/"],
    ["GET", "/api/assets/accounts/a1/cookie/reveal?x=1"],
    ["POST", "/api/assets/accounts"],
    ["POST", "/api/assets/accounts/a1/activate"],
    ["DELETE", "/api/assets/accounts/a1"],
    ["POST", "/api/assets/config"],
    ["POST", "/api/backends"],
    ["PUT", "/api/backends/win"],
    ["DELETE", "/api/backends/win"],
    ["POST", "/api/devices/settings"],
    ["POST", "/api/devices/agent/pair"],
    ["POST", "/api/devices/agent/unpair"],
    ["POST", "/api/devices/agent/routes"],
    ["DELETE", "/api/devices/agent/routes"],
    ["POST", "/api/devices/agent/approvals"],
    ["POST", "/api/rojo/projects"],
    ["POST", "/api/rojo/plugin/install"],
    ["POST", "/api/quit"],
  ];
  for (const [method, path] of refused) assert.match(device(method, path) || "", /hub PC/, `${method} ${path}`);
  const allowed = [
    ["GET", "/api/status"],
    ["GET", "/api/assets/state"],
    ["GET", "/api/assets/accounts"],
    ["GET", "/api/devices"],
    ["POST", "/api/backends/win/restart"],
    ["POST", "/api/assets/requests/3/approve"],
    ["POST", "/api/devices/agent/ping"],
    ["POST", "/mcp"],
  ];
  for (const [method, path] of allowed) assert.equal(device(method, path), null, `${method} ${path}`);
});

test("a device without \"Can approve uploads\" only looks; its agents still reach MCP", () => {
  const viewOnly = (method, path) => deviceRequestProblem({ method, path, auth: "bearer", canApprove: false });
  for (const path of ["/api/assets/requests/3/approve", "/api/assets/requests/3/deny", "/api/backends/win/restart", "/api/devices/agent/ping"]) assert.match(viewOnly("POST", path) || "", /view only/, path);
  for (const [method, path] of [["GET", "/api/status"], ["GET", "/api/assets/state"], ["POST", "/mcp"], ["POST", "/transfer"]]) assert.equal(viewOnly(method, path), null, `${method} ${path}`);
  assert.match(viewOnly("GET", "/api/assets/accounts/a/cookie/reveal") || "", /hub PC/, "secrets stay with the hub either way");
  assert.equal(deviceRequestProblem({ method: "POST", path: "/api/assets/requests/3/approve", auth: "bearer" }) !== null, true, "off unless said otherwise");
});

test("a device's changes need the Authorization header, not the cookie", () => {
  assert.equal(device("GET", "/api/status", "cookie"), null);
  assert.match(device("POST", "/api/backends/win/restart", "cookie"), /Authorization/);
  assert.equal(device("POST", "/api/backends/win/restart", "bearer"), null);
});

test("the dashboard's middleware refuses an agent's approval with 403 and lets the window's through", () => {
  const guard = createRequestGuard({ dashboard });
  const run = (req) => {
    let status = null, body = null, passed = false;
    const res = { status(code) { status = code; return this; }, json(value) { body = value; return this; } };
    guard({ headers: {}, ...req }, res, () => { passed = true; });
    return { status, body, passed };
  };
  const approve = { method: "POST", originalUrl: "/api/assets/requests/7/approve" };
  const agent = run({ ...approve, headers: { host: "127.0.0.1:4747" } });
  assert.equal(agent.status, 403, "no Origin is no longer a pass");
  assert.match(agent.body.error, /^Refused: only the Roblox Agent Gateway window can do this\.$/);
  assert.equal(run({ ...approve, headers: { host: "127.0.0.1:4747", "x-rag-dashboard": "wrong" } }).status, 403);
  assert.equal(run({ ...approve, headers: { host: "127.0.0.1:4747", "x-rag-dashboard": TOKEN } }).passed, true);
  // A device that may approve, and one that may not.
  const viaDevice = { headers: { host: "hub.tail0000.ts.net:4760" }, ragDevice: "agent", ragAuth: "bearer" };
  assert.equal(run({ ...viaDevice, ...approve, ragCanApprove: true }).passed, true);
  assert.equal(run({ ...viaDevice, ...approve, ragCanApprove: false }).status, 403);
});

test("the middleware refuses with 403 and lets the rest through", () => {
  const run = (req) => {
    let status = null, body = null, passed = false;
    const res = { status(code) { status = code; return this; }, json(value) { body = value; return this; } };
    guardRequests({ headers: {}, ...req }, res, () => { passed = true; });
    return { status, body, passed };
  };
  assert.deepEqual(run({ method: "GET", headers: { host: "127.0.0.1:4747" }, url: "/api/status" }), { status: null, body: null, passed: true });
  const rebound = run({ method: "GET", headers: { host: "evil.example" }, url: "/api/status" });
  assert.equal(rebound.status, 403);
  assert.match(rebound.body.error, /^Refused: /);
  // Through the device port the Host is the hub's tailnet or LAN name.
  const viaDevice = { headers: { host: "hub.tail0000.ts.net:4760" }, ragDevice: "agent", ragAuth: "bearer" };
  assert.equal(run({ ...viaDevice, method: "GET", originalUrl: "/api/status" }).passed, true);
  assert.equal(run({ ...viaDevice, method: "GET", originalUrl: "/api/assets/accounts/a/cookie/reveal" }).status, 403);
});
