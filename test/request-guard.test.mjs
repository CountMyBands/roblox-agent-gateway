import assert from "node:assert/strict";
import test from "node:test";

import { deviceRequestProblem, guardRequests, isLoopbackHost, localRequestProblem } from "../lib/request-guard.js";

const local = (method, headers) => localRequestProblem({ method, headers });
const device = (method, path, auth = "bearer") => deviceRequestProblem({ method, path, auth });

test("the dashboard answers only to loopback host names", () => {
  for (const host of ["127.0.0.1:4747", "localhost:4747", "LOCALHOST", "[::1]:4747", "127.0.0.1"]) assert.ok(isLoopbackHost(host), host);
  for (const host of ["evil.example:4747", "127.0.0.1.evil.example", "hub.tail0000.ts.net:4760", "", undefined]) assert.ok(!isLoopbackHost(host), String(host));
  assert.equal(local("GET", { host: "127.0.0.1:4747" }), null);
  assert.match(local("GET", { host: "evil.example:4747" }), /127\.0\.0\.1/, "a rebound name is refused, even to read");
});

test("changes come from the dashboard's own page or from programs that send no Origin", () => {
  const host = "127.0.0.1:4747";
  assert.equal(local("POST", { host }), null, "MCP clients and scripts send no Origin");
  assert.equal(local("POST", { host, origin: "http://127.0.0.1:4747" }), null);
  assert.equal(local("DELETE", { host, origin: "http://localhost:5000" }), null, "another loopback port is still this PC");
  assert.ok(local("POST", { host, origin: "https://evil.example" }));
  assert.ok(local("POST", { host, origin: "null" }), "sandboxed pages send Origin: null");
  assert.equal(local("GET", { host, origin: "https://evil.example" }), null, "reads are left to CORS, which sends nothing back");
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

test("a device's changes need the Authorization header, not the cookie", () => {
  assert.equal(device("GET", "/api/status", "cookie"), null);
  assert.match(device("POST", "/api/backends/win/restart", "cookie"), /Authorization/);
  assert.equal(device("POST", "/api/backends/win/restart", "bearer"), null);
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
